import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDatabaseBackup, restoreDatabaseBackup, verifyDatabaseFile } from '../src/app-state/backup.js';
import { DOCUMENT_TYPES, SINGLETON_DOCUMENT_KEY } from '../src/app-state/document-types.js';
import { MutationReuseError, RevisionConflictError } from '../src/app-state/errors.js';
import { AppStateRepository } from '../src/app-state/repository.js';
import { UserStateRedoLog } from '../src/chat-state/redo-log.js';
import { registerRecoveryLog, unregisterRecoveryLog } from '../src/user-state/recovery-log-registry.js';

describe('race-proof application state', () => {
    let directory;
    let repository;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-app-state-'));
        repository = new AppStateRepository(directory);
    });

    afterEach(() => {
        repository?.close();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('accepts exactly one writer for a shared expected revision', () => {
        const first = repository.commitDocument({
            type: DOCUMENT_TYPES.NATIVE_SETTINGS,
            key: SINGLETON_DOCUMENT_KEY,
            value: { winner: 'first' },
            expectedRevision: 0,
            mutationId: 'first',
        });

        expect(first.revision).toBe(1);
        expect(() => repository.commitDocument({
            type: DOCUMENT_TYPES.NATIVE_SETTINGS,
            key: SINGLETON_DOCUMENT_KEY,
            value: { winner: 'stale' },
            expectedRevision: 0,
            mutationId: 'stale',
        })).toThrow(RevisionConflictError);
        expect(repository.getDocument(DOCUMENT_TYPES.NATIVE_SETTINGS, SINGLETON_DOCUMENT_KEY).value)
            .toEqual({ winner: 'first' });
    });

    test('makes identical mutation retries idempotent and rejects mismatched reuse', () => {
        const request = {
            type: DOCUMENT_TYPES.MULTIHOG_GLOBAL,
            key: SINGLETON_DOCUMENT_KEY,
            value: { theme: 'night' },
            expectedRevision: 0,
            mutationId: 'same-mutation',
        };
        const first = repository.commitDocument(request);
        const retry = repository.commitDocument(request);
        expect(retry).toMatchObject({ revision: first.revision, checksum: first.checksum, idempotent: true });
        expect(() => repository.commitDocument({ ...request, value: { theme: 'day' } })).toThrow(MutationReuseError);
    });

    test('rolls back a failure between the document write and receipt', () => {
        repository.close();
        repository = new AppStateRepository(directory, { testHooks: { afterDocumentWrite: () => { throw new Error('injected'); } } });
        expect(() => repository.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN,
            key: 'chat-a',
            value: { memo: 'must not survive' },
            expectedRevision: 0,
            mutationId: 'rollback',
        })).toThrow('injected');
        expect(repository.getDocument(DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, 'chat-a')).toBeNull();
    });

    test('preserves the original post-commit recovery failure and replays deletion', () => {
        const recovery = new UserStateRedoLog(directory);
        registerRecoveryLog(directory, recovery);
        const request = { type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, key: 'delete-recovery', expectedRevision: 1,
            mutationId: 'delete-recovery-mutation' };
        try {
            repository.commitDocument({ type: request.type, key: request.key, value: { memo: 'committed' },
                expectedRevision: 0, mutationId: 'delete-seed' });
            const commit = recovery.commit.bind(recovery);
            let fail = true;
            recovery.commit = (...args) => {
                if (fail) {
                    fail = false;
                    throw new Error('post-commit recovery failure');
                }
                return commit(...args);
            };
            expect(() => repository.deleteDocument(request)).toThrow('post-commit recovery failure');
            expect(repository.getDocument(request.type, request.key)).toBeNull();
            expect(repository.deleteDocument(request)).toMatchObject({ deleted: true, idempotent: true });
        } finally {
            unregisterRecoveryLog(directory, recovery);
        }
    });

    test('stores only ten checksum-deduplicated memo/map history steps outside campaign JSON', () => {
        const memoHistory = Array.from({ length: 14 }, (_, index) => `memo-${index}`);
        const dungeonMapHistory = Array.from({ length: 14 }, (_, index) => ({ site: index }));
        repository.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, key: 'history',
            value: { currentMemo: 'live', memoHistory, dungeonMapHistory }, expectedRevision: 0, mutationId: 'seed',
        });
        const raw = repository.database.prepare(`SELECT payload FROM documents
            WHERE document_type = 'multihog-campaign' AND document_key = 'history'`).get();
        expect(JSON.parse(raw.payload)).toEqual({ currentMemo: 'live' });
        const hydrated = repository.getDocument(DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, 'history');
        expect(hydrated.value.memoHistory).toHaveLength(10);
        expect(hydrated.value.dungeonMapHistory).toHaveLength(10);
    });

    test('undoes and redoes campaign memo history with revisions', () => {
        repository.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, key: 'undoable',
            value: { currentMemo: 'live', memoHistory: ['previous'], dungeonMapHistory: [{ map: 1 }] },
            expectedRevision: 0, mutationId: 'seed',
        });
        const undone = repository.mutateCampaignHistory('undoable', 'undo', { expectedRevision: 1, currentMapSnapshot: { map: 2 } });
        expect(undone).toMatchObject({ changed: true, revision: 2, mapSnapshot: { map: 1 } });
        expect(repository.getDocument(DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, 'undoable').value.currentMemo).toBe('previous');
        const redone = repository.mutateCampaignHistory('undoable', 'redo', { expectedRevision: 2 });
        expect(redone).toMatchObject({ changed: true, revision: 3, mapSnapshot: { map: 2 } });
        expect(repository.getDocument(DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, 'undoable').value.currentMemo).toBe('live');
    });

    test('requires current revisions for campaign clone, rekey, and delete', () => {
        repository.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, key: 'source', value: { currentMemo: 'source' },
            expectedRevision: 0, mutationId: 'source-seed',
        });
        expect(() => repository.cloneCampaign('source', 'branch', 'clone-stale', 0))
            .toThrow(RevisionConflictError);
        const clone = repository.cloneCampaign('source', 'branch', 'clone-current', 1);
        expect(clone).toMatchObject({ revision: 1, value: { currentMemo: 'source' } });
        expect(() => repository.rekeyCampaign('branch', 'renamed', 0)).toThrow(RevisionConflictError);
        const rekeyed = repository.rekeyCampaign('branch', 'renamed', 1);
        expect(rekeyed).toMatchObject({ revision: 1, value: { currentMemo: 'source' } });
        expect(() => repository.deleteCampaign('renamed', 0)).toThrow(RevisionConflictError);
        expect(repository.deleteCampaign('renamed', 1)).toEqual({ deleted: true });
    });

    test('does not duplicate separately managed Multihog state in native settings', () => {
        repository.commitDocument({
            type: DOCUMENT_TYPES.NATIVE_SETTINGS,
            key: SINGLETON_DOCUMENT_KEY,
            value: { extension_settings: { rpg_tracker: { chatStates: { huge: 'payload' } }, other: { keep: true } } },
            expectedRevision: 0,
            mutationId: 'native-with-tracker',
        });
        expect(repository.getDocument(DOCUMENT_TYPES.NATIVE_SETTINGS, SINGLETON_DOCUMENT_KEY).value).toEqual({
            extension_settings: { other: { keep: true } },
        });
    });

    test('strips retired global and lore-scope fields at the database boundary', () => {
        repository.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_GLOBAL, key: SINGLETON_DOCUMENT_KEY,
            value: { enabled: true, chatStates: { old: {} }, routerHistory: [{}], activeRouterKeys: ['NPC:1'] },
            expectedRevision: 0, mutationId: 'sanitized-global',
        });
        expect(repository.getDocument(DOCUMENT_TYPES.MULTIHOG_GLOBAL, SINGLETON_DOCUMENT_KEY).value)
            .toEqual({ enabled: true });

        repository.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, key: 'sanitized-campaign',
            value: {
                currentMemo: 'keep', activeRouterKeys: ['NPC:1'], routerLog: [{ record: ['NPC:1'] }],
                mapEvolutionBacklogBySite: { crypt: Array.from({ length: 140 }, (_, index) => ({ index })) },
            },
            expectedRevision: 0, mutationId: 'sanitized-campaign',
        });
        const campaign = repository.getDocument(DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, 'sanitized-campaign').value;
        expect(campaign).not.toHaveProperty('activeRouterKeys');
        expect(campaign).not.toHaveProperty('routerLog');
        expect(campaign.mapEvolutionBacklogBySite.crypt).toHaveLength(100);
    });

    test('verifies, restores, and quarantines a whole-database backup', async () => {
        repository.commitDocument({
            type: 'test', key: 'restored', value: { version: 1 }, expectedRevision: 0, mutationId: 'one',
        });
        const backup = await createDatabaseBackup(repository, 'manual');
        repository.commitDocument({
            type: 'test', key: 'restored', value: { version: 2 }, expectedRevision: 1, mutationId: 'two',
        });
        const result = await restoreDatabaseBackup(directory, backup.name, () => {
            repository.close();
            repository = null;
        });
        expect(result.verification.healthy).toBe(true);
        repository = new AppStateRepository(directory);
        expect(repository.getDocument('test', 'restored').value).toEqual({ version: 1 });
        expect(fs.existsSync(result.quarantineDirectory)).toBe(true);
    });

    test('rejects a corrupt database during verification', async () => {
        const corrupt = path.join(directory, 'corrupt.sqlite3');
        fs.writeFileSync(corrupt, 'not a database');
        await expect(verifyDatabaseFile(corrupt)).rejects.toThrow();
    });

});

describe('campaign image maps', () => {
    test('allows intentional empty portrait maps without preservation heuristics', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-empty-maps-'));
        const state = new AppStateRepository(root);
        const existing = {
            currentMemo: 'keep me',
            customPortraits: { Drazog: 'keep.png' },
            customLocationImages: { Camp: 'camp.png' },
        };
        const incoming = { currentMemo: 'new memo', customPortraits: {}, customLocationImages: {} };
        expect(state.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, key: 'empty-maps', value: existing,
            expectedRevision: 0, mutationId: 'maps-1',
        }).revision).toBe(1);
        state.commitDocument({
            type: DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, key: 'empty-maps', value: incoming,
            expectedRevision: 1, mutationId: 'maps-2',
        });
        expect(state.getDocument(DOCUMENT_TYPES.MULTIHOG_CAMPAIGN, 'empty-maps').value).toMatchObject(incoming);
        state.close();
        fs.rmSync(root, { recursive: true, force: true });
    });
});

describe('UserStateRedoLog cross-instance safety', () => {
    test('preserves frames and checksum chain across interleaved appends and prunes', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-redo-sync-'));
        try {
            const first = new UserStateRedoLog(root);
            const second = new UserStateRedoLog(root);

            first.prepare(1, 'm-1', 'req-1', []);
            first.commit(1, 'm-1', 'res-1');
            first.prepare(2, 'm-2', 'req-2', []);
            first.commit(2, 'm-2', 'res-2');

            // Second instance appends after first loaded and wrote 1–2.
            second.prepare(3, 'm-3', 'req-3', []);
            second.commit(3, 'm-3', 'res-3');

            // First instance prunes using its previously stale in-memory state;
            // it must reload and preserve sequence 3.
            const pruned = first.pruneThrough(1);
            expect(pruned.prunedThrough).toBe(1);
            expect(pruned.remainingFrames).toBe(4); // PREPARED+COMMITTED for 2 and 3

            // Second instance appends after prune; it must reload and chain
            // onto the re-hashed tail instead of its deleted pre-prune lastHash.
            second.prepare(4, 'm-4', 'req-4', []);
            second.commit(4, 'm-4', 'res-4');

            // Fresh load must verify the full checksum chain and see 2, 3, and 4.
            const reopened = new UserStateRedoLog(root);
            expect(reopened.frames.map(frame => `${frame.kind}:${frame.sequence}`)).toEqual([
                'PREPARED:2', 'COMMITTED:2',
                'PREPARED:3', 'COMMITTED:3',
                'PREPARED:4', 'COMMITTED:4',
            ]);
            expect(reopened.coveredThrough).toBe(1);
            expect(reopened.nextSequence).toBe(5);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
