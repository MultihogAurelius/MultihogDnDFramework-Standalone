import { ADVENTURE_ENTITY_BATCH_LIMIT, ADVENTURE_ENTITY_CATEGORIES } from '../../adventure-wizard-prompts.js';
import { normalizeInstantActionInstructions } from './instant-action-instructions.js';
import { generateUuid } from '../../../../multihog/uuid.js';

const CATEGORY_LABELS = Object.freeze({
    LOC: 'Locations',
    FAC: 'Factions',
    NPC: 'NPCs',
});

function fingerprint(value) {
    return JSON.stringify(value ?? null);
}

function isAbortError(error) {
    return error?.name === 'AbortError' || error?.code === 'ABORTED' || error?.code === 'ADVENTURE_CANCELLED';
}

function isUncertainWriteError(error) {
    if (!error || isAbortError(error)) return false;
    const status = Number(error.status || 0);
    // Network failures (status 0) or 5xx timeouts might have committed server-side.
    if (status === 0 || status >= 500) return true;
    return false;
}

function entityFingerprint(entity) {
    return JSON.stringify({
        category: String(entity?.category || '').toUpperCase(),
        label: String(entity?.label || '').trim(),
        keys: Array.isArray(entity?.keys) ? [...entity.keys].sort() : null,
        fields: Array.isArray(entity?.fields)
            ? entity.fields.map(field => [String(field?.key || ''), String(field?.value || '')]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
            : null,
        content: typeof entity?.content === 'string' ? entity.content : null,
    });
}

function matchesCreatedEntity(expected, actual) {
    // A catalog row is sufficient evidence only when all durable identity fields
    // are present; labels alone can collide with an unrelated concurrent write.
    if (!actual || !Array.isArray(actual.keys) || !Array.isArray(actual.fields) || typeof actual.content !== 'string') return false;
    return entityFingerprint(expected) === entityFingerprint(actual);
}

function isNonRetriableError(error) {
    if (isAbortError(error)) return true;
    const code = String(error?.code || '');
    return [
        'CHARACTER_SETUP_DETACHED',
        'CHAT_CHANGED',
        'CAMPAIGN_CHANGED',
        'LOAD_TOKEN_REQUIRED',
        'REVISION_CONFLICT',
        'CHAT_NOT_EMPTY',
        'ADVENTURE_SCOPE_CONFLICT',
        'ENTRY_SCOPE_CONFLICT',
        'ENTRY_BOOK_SHARED',
    ].includes(code);
}

function normalizeCounts(raw = {}) {
    const clamp = v => Math.max(0, Math.min(20, Math.floor(Number(v) || 0)));
    return {
        LOC: clamp(raw.LOC),
        FAC: clamp(raw.FAC),
        NPC: clamp(raw.NPC),
    };
}

function hasImportSource(importInput) {
    if (!importInput) return false;
    return Boolean((Array.isArray(importInput.worldBooks) && importInput.worldBooks.length > 0)
        || String(importInput.source || '').trim());
}

/**
 * In-memory sequential coordinator for the Create Adventure wizard.
 * Retains acknowledged campaign work across failures/checkpoints, enforces
 * strict stage order, zero calls for skipped stages, at most one automatic
 * retry per failed generation batch (never Stage 7), uncertain-write
 * reconciliation, cancellation, and chat/scope safety fences.
 */
export function createAdventureWizardCoordinator(deps) {
    const {
        ensureSession,
        prepareLibraryWorld = null,
        flushState,
        applyConfiguration,
        saveGenre,
        ensureInitialTime = () => Promise.resolve(),
        readScopeState,
        readLoreEntries,
        runWorldImport,
        generateEntityBatch,
        commitEntities,
        planWorldRoutes = () => Promise.resolve({ ok: true, routesAdded: 0 }),
        revealInitialWorld = () => Promise.resolve({ ok: true, skipped: true, sitesRevealed: 0, routesRevealed: 0 }),
        generateIntegration,
        commitIntegration,
        generateEconomyAnchor,
        saveEconomyAnchor = () => Promise.resolve(),
        generateScenario,
        rollArchetype,
        createCharacter,
        generateLore,
        readCharacter,
        createPlayerCard,
        commitPlayerCard,
        startOpening,
        refreshManifest = () => Promise.resolve(),
        createMutationId = () => generateUuid(),
        now = () => Date.now(),
        onStateChange = () => {},
    } = deps;

    const state = {
        running: false,
        startedAt: null,
        finishedAt: null,
        currentOperation: '',
        phase: 'idle', // idle | running | checkpoint-scenario | checkpoint-character | failed | cancelled | completed
        chatId: null,
        scopeId: null,
        session: null,
        committedLore: '',
        importDone: false,
        importFingerprint: '',
        importedIds: [],
        importArtwork: null,
        generatedEntities: [],
        generatedCounts: { LOC: 0, FAC: 0, NPC: 0 },
        requestedCounts: { LOC: 4, FAC: 2, NPC: 6 },
        entitiesDone: false,
        integrationDone: false,
        integratedEntityCount: 0,
        economyDone: false,
        economyAnchor: '',
        scenario: null,
        scenarioFingerprint: '',
        scenarioStale: false,
        character: null,
        characterFingerprint: '',
        characterStale: false,
        openingDone: false,
        failedStage: null,
        lastError: null,
    };

    const rolledArchetypes = new Map();

    /** @type {AbortController|null} */
    let abortController = null;

    function snapshot() {
        return {
            running: state.running,
            startedAt: state.startedAt,
            finishedAt: state.finishedAt,
            currentOperation: state.currentOperation,
            phase: state.phase,
            chatId: state.chatId,
            scopeId: state.scopeId,
            directLoreDone: Boolean(state.committedLore),
            importDone: state.importDone,
            importedIds: [...state.importedIds],
            importArtwork: state.importArtwork,
            generatedEntities: state.generatedEntities.map(e => ({ ...e })),
            generatedCounts: { ...state.generatedCounts },
            requestedCounts: { ...state.requestedCounts },
            entitiesDone: state.entitiesDone,
            integrationDone: state.integrationDone,
            economyDone: state.economyDone,
            economyAnchor: state.economyAnchor,
            scenario: state.scenario ? structuredClone(state.scenario) : null,
            scenarioStale: state.scenarioStale,
            character: state.character ? { ...state.character } : null,
            characterStale: state.characterStale,
            openingDone: state.openingDone,
            failedStage: state.failedStage ? { ...state.failedStage } : null,
            lastError: state.lastError,
        };
    }

    function notify() {
        onStateChange(snapshot());
    }

    function setOperation(text) {
        state.currentOperation = text;
        notify();
    }

    function assertSafe(signal) {
        if (signal?.aborted) {
            throw new DOMException('Create Adventure was cancelled.', 'AbortError');
        }
        state.session?.assertCurrent?.();
    }

    async function assertScopeSafe(signal) {
        assertSafe(signal);
        const scope = await readScopeState();
        assertSafe(signal);
        if (state.chatId && scope.chatId !== state.chatId) {
            throw Object.assign(new Error('The target campaign changed during Create Adventure.'), { code: 'CHAT_CHANGED' });
        }
        if (state.scopeId && scope.scopeId !== state.scopeId) {
            throw Object.assign(new Error('The campaign lore scope changed during Create Adventure.'), { code: 'ADVENTURE_SCOPE_CONFLICT' });
        }
        return scope;
    }

    /** Reconcile uncertain entity commit by checking live scope catalog before retrying with the same mutationId. */
    async function commitEntitiesWithReconcile(entities, scopeBefore, signal) {
        const mutationId = createMutationId();
        try {
            return await commitEntities({
                scopeId: scopeBefore.scopeId,
                expectedScopeRevision: scopeBefore.scopeRevision,
                expectedBookRevisions: scopeBefore.bookRevisions,
                entities,
                mutationId,
            });
        } catch (error) {
            if (!isUncertainWriteError(error)) throw error;
            const live = await assertScopeSafe(signal);
            const beforeIds = new Set((scopeBefore.entries || []).map(e => e.id));
            const newlyCreated = (live.entries || []).filter(e => !beforeIds.has(e.id));
            const unmatched = new Set(newlyCreated.keys());
            const created = [];
            if (newlyCreated.length === entities.length) {
                for (const entity of entities) {
                    const index = newlyCreated.findIndex((row, rowIndex) => unmatched.has(rowIndex) && matchesCreatedEntity(entity, row));
                    if (index < 0) break;
                    unmatched.delete(index);
                    created.push(newlyCreated[index]);
                }
            }
            if (created.length === entities.length && unmatched.size === 0) {
                return {
                    ok: true,
                    created: created.map(row => ({
                        id: row.id,
                        category: row.category,
                        label: row.label,
                        path: row.path || row.label,
                        book: row.book || '',
                    })),
                    scopeRevision: live.scopeRevision,
                    bookRevisions: live.bookRevisions,
                };
            }
            // The server receipt is authoritative. Never infer success from a
            // label, count, or unrelated catalog change.
            return commitEntities({
                scopeId: scopeBefore.scopeId,
                expectedScopeRevision: scopeBefore.scopeRevision,
                expectedBookRevisions: scopeBefore.bookRevisions,
                entities,
                mutationId,
            });
        }
    }

    async function commitIntegrationWithReconcile(allowedEntryIds, updates, scopeBefore, signal) {
        const mutationId = createMutationId();
        try {
            return await commitIntegration({
                scopeId: scopeBefore.scopeId,
                expectedScopeRevision: scopeBefore.scopeRevision,
                expectedBookRevisions: scopeBefore.bookRevisions,
                allowedEntryIds,
                updates,
                mutationId,
            });
        } catch (error) {
            if (!isUncertainWriteError(error)) throw error;
            await assertScopeSafe(signal);
            // A scope revision can come from any writer. Only the exact mutation
            // receipt can establish that this integration committed.
            return commitIntegration({
                scopeId: scopeBefore.scopeId,
                expectedScopeRevision: scopeBefore.scopeRevision,
                expectedBookRevisions: scopeBefore.bookRevisions,
                allowedEntryIds,
                updates,
                mutationId,
            });
        }
    }

    async function withSingleAutoRetry(stageName, operation, signal) {
        let attempts = 0;
        while (true) {
            assertSafe(signal);
            try {
                return await operation(attempts);
            } catch (error) {
                if (isNonRetriableError(error) || attempts >= 1) throw error;
                attempts += 1;
                setOperation(`${stageName} failed — automatic retry (1/1)…`);
            }
        }
    }

    function scenarioKeyFor(config) {
        return fingerprint({
            genre: config.genre,
            premise: config.premise || '',
            startingCircumstances: config.startingCircumstances || '',
            extraInstructions: config.adventureInstructions || '',
            libraryWorld: config.libraryWorld ? { ...config.libraryWorld } : null,
            loreInstruction: state.committedLore,
            importedIds: state.importedIds,
            generatedIds: state.generatedEntities.map(e => e.id),
        });
    }

    function characterKeyFor(config) {
        return fingerprint({
            genre: config.genre,
            character: config.character || {},
            connectToWorld: config.connectToWorld !== false,
            scenarioText: state.scenario?.scenario || '',
            referenceIds: state.scenario?.referenceIds || [],
        });
    }

    /** Record upstream edits to invalidate dependent unfinished stages without deleting committed data. */
    function noteUpstreamChange(config) {
        if (state.scenario && !state.openingDone) {
            const key = scenarioKeyFor(config);
            if (state.scenarioFingerprint && state.scenarioFingerprint !== key) {
                state.scenarioStale = true;
            }
        }
        if (!state.character && state.characterFingerprint) {
            state.characterStale = true;
        }
        notify();
    }

    function updateScenarioDraft(text) {
        if (!state.scenario) return;
        const trimmed = String(text ?? '');
        if (state.scenario.scenario === trimmed) return;
        state.scenario = { ...state.scenario, scenario: trimmed };
        // Scenario text changed; mark unfinished character generation stale without deleting a committed character.
        if (!state.character) state.characterStale = true;
        notify();
    }

    function cancel() {
        if (abortController && !abortController.signal.aborted) {
            abortController.abort();
        }
    }

    async function ensureTargetSession(config, signal) {
        assertSafe(signal);
        if (!state.session) {
            setOperation(config.libraryWorld ? 'Launching the selected saved world…' : 'Preparing campaign…');
            const launched = config.libraryWorld && prepareLibraryWorld
                ? await prepareLibraryWorld(config.libraryWorld, signal)
                : null;
            assertSafe(signal);
            const expectedChatId = launched?.chatId || null;
            const session = await ensureSession({ genre: config.genre, prepare: config.prepare, libraryWorld: config.libraryWorld, expectedChatId });
            if (signal.aborted) {
                throw new DOMException('Create Adventure was cancelled.', 'AbortError');
            }
            if (expectedChatId && session.chatId !== expectedChatId) {
                throw Object.assign(new Error('The launched world chat changed during setup.'), { code: 'CHAT_CHANGED' });
            }
            session.assertCurrent();
            await flushState();
            session.assertCurrent();
            await applyConfiguration();
            session.assertCurrent();
            await saveGenre(config.genre);
            session.assertCurrent();
            await ensureInitialTime({ chatId: session.chatId });
            session.assertCurrent();
            state.session = session;
            state.chatId = session.chatId;
            const scope = await readScopeState();
            session.assertCurrent();
            state.scopeId = scope.scopeId;
        } else {
            await flushState();
            await assertScopeSafe(signal);
            await ensureInitialTime({ chatId: state.chatId });
            assertSafe(signal);
        }
    }

    async function runStage2Import(config, signal) {
        if (!hasImportSource(config.importInput) || state.importDone) return;
        const fp = fingerprint({
            source: config.importInput.source || '',
            extraInstructions: config.importInput.extraInstructions || '',
            worldBooks: (config.importInput.worldBooks || []).map(b => [b.name, b.entries?.length || 0]),
            chunkTokens: config.importInput.chunkTokens,
        });
        setOperation('Stage 2/8 — Importing world material…');
        const outcome = await runWorldImport(config.importInput, {
            connectionSettings: config.connections?.import || null,
            targetChatId: state.chatId,
            stopSignal: signal,
        });
        assertSafe(signal);
        if (outcome.detached) {
            throw Object.assign(new Error('The campaign changed during world import.'), { code: 'CHAT_CHANGED' });
        }
        const affected = [...(outcome.affectedIds || [])];
        if (affected.length) {
            state.importedIds = [...new Set([...state.importedIds, ...affected])];
            void refreshManifest().catch(() => {});
        }
        if (!outcome.ok) {
            const msg = outcome.message || 'World import failed before completing all chunks.';
            throw Object.assign(new Error(msg), { code: outcome.code || 'WORLD_IMPORT_FAILED' });
        }
        state.importDone = true;
        state.importFingerprint = fp;
        state.importArtwork = config.importInput.artwork || null;
        notify();
    }

    async function runStage3Entities(config, signal) {
        const counts = normalizeCounts(config.counts);
        state.requestedCounts = counts;
        const totalRequested = counts.LOC + counts.FAC + counts.NPC;
        if (totalRequested === 0) {
            state.entitiesDone = true;
            return;
        }
        const needsMore = ADVENTURE_ENTITY_CATEGORIES.some(cat => state.generatedCounts[cat] < counts[cat]);
        if (!needsMore) {
            state.entitiesDone = true;
            return;
        }

        for (const category of ADVENTURE_ENTITY_CATEGORIES) {
            const target = counts[category];
            if (target <= 0) continue;

            // Two-phase LOC generation when World Maps tier plan is active:
            // commit T1 regions first so T2 sites reference real LOC:N IDs (no $batch:N math).
            const locPhases = category === 'LOC' && config.worldMapTierPlan
                ? (() => {
                    const t1Total = Math.min(target, Math.max(0, Number(config.worldMapTierPlan.t1Count) || 0));
                    const t2Total = Math.max(0, target - t1Total);
                    return [
                        ...(t1Total > 0 ? [{ label: 'T1 Regions', count: t1Total, phase: 'T1' }] : []),
                        ...(t2Total > 0 ? [{ label: 'T2 Sites', count: t2Total, phase: 'T2' }] : []),
                    ];
                })()
                : [{ label: CATEGORY_LABELS[category], count: target, phase: null }];

            let generatedInCategorySoFar = state.generatedCounts[category];
            for (const phaseSpec of locPhases) {
                const phaseEndTarget = Math.min(target, generatedInCategorySoFar + phaseSpec.count);
                const totalBatches = Math.ceil(phaseSpec.count / ADVENTURE_ENTITY_BATCH_LIMIT);
                let batchIndex = 0;

                while (state.generatedCounts[category] < phaseEndTarget) {
                    const remainingForPhase = phaseEndTarget - state.generatedCounts[category];
                    const batchTarget = Math.min(ADVENTURE_ENTITY_BATCH_LIMIT, remainingForPhase);
                    let remainingInBatch = batchTarget;
                    let autoRetriesUsed = 0;

                    while (remainingInBatch > 0) {
                        assertSafe(signal);
                        setOperation(`Stage 3/8 — Generating ${phaseSpec.label} (${state.generatedCounts[category]}/${target}, batch ${Math.min(batchIndex + 1, totalBatches)}/${totalBatches})…`);
                        let batchResult;
                        try {
                            batchResult = await generateEntityBatch({
                                category,
                                count: remainingInBatch,
                                genre: config.genre,
                                premise: config.premise || '',
                                extraInstructions: config.worldInstructions || '',
                                characterTheme: config.characterTheme,
                                batchIndex,
                                batchCount: totalBatches,
                                ...(category === 'LOC' && config.worldMapTierPlan
                                    ? { worldMapTierPlan: { ...config.worldMapTierPlan, ...(phaseSpec.phase ? { phase: phaseSpec.phase } : {}) } }
                                    : {}),
                                connectionSettings: config.connections?.world || null,
                                signal,
                            });
                        } catch (error) {
                            if (isNonRetriableError(error) || autoRetriesUsed >= 1) throw error;
                            autoRetriesUsed += 1;
                            setOperation(`Stage 3/8 — Retrying ${phaseSpec.label} batch (1/1)…`);
                            continue;
                        }
                        assertSafe(signal);

                        const accepted = Array.isArray(batchResult?.entities) ? batchResult.entities : [];
                        if (accepted.length > 0) {
                            const scopeBefore = await assertScopeSafe(signal);
                            const committed = await commitEntitiesWithReconcile(accepted, scopeBefore, signal);
                            assertSafe(signal);
                            const created = committed.created || [];
                            state.generatedEntities.push(...created);
                            state.generatedCounts[category] += created.length;
                            remainingInBatch = Math.max(0, remainingInBatch - created.length);
                            void refreshManifest().catch(() => {});
                            notify();
                        }

                        if (remainingInBatch > 0) {
                            if (autoRetriesUsed >= 1) {
                                throw Object.assign(
                                    new Error(`Could not generate all requested ${phaseSpec.label} (${state.generatedCounts[category]}/${target} created). Retry to finish the remaining entries.`),
                                    { code: 'ADVENTURE_ENTITY_BATCH_INCOMPLETE' },
                                );
                            }
                            autoRetriesUsed += 1;
                            setOperation(`Stage 3/8 — Retrying ${remainingInBatch} missing ${phaseSpec.label} (1/1)…`);
                        }
                    }
                    batchIndex += 1;
                }
                generatedInCategorySoFar = state.generatedCounts[category];
            }
            if (category === 'LOC' && config.worldMapTierPlan && state.generatedCounts.LOC > 0) {
                setOperation('Stage 3/8 — Connecting world sites with routes…');
                try {
                    await planWorldRoutes({ chatId: state.chatId });
                } catch {
                    // Locations are already safely committed; route generation can be retried later.
                }
            }
        }
        state.entitiesDone = true;
        notify();
    }

    async function runStage4Integration(config, signal) {
        if (state.generatedEntities.length === 0) {
            state.integrationDone = true;
            return;
        }
        if (state.integrationDone && state.integratedEntityCount === state.generatedEntities.length) return;
        const generatedEntryIds = state.generatedEntities.map(e => e.id);

        await withSingleAutoRetry('Stage 4/8 — World integration', async () => {
            setOperation('Stage 4/8 — Connecting world entities…');
            const integration = await generateIntegration({
                genre: config.genre,
                premise: config.premise || '',
                extraInstructions: config.worldInstructions || '',
                characterTheme: config.characterTheme,
                generatedEntryIds,
                connectionSettings: config.connections?.world || null,
                signal,
            });
            assertSafe(signal);
            const scopeBefore = await assertScopeSafe(signal);
            await commitIntegrationWithReconcile(generatedEntryIds, integration.updates, scopeBefore, signal);
            assertSafe(signal);
            void refreshManifest().catch(() => {});
        }, signal);

        state.integrationDone = true;
        state.integratedEntityCount = state.generatedEntities.length;
        notify();
    }

    async function runStage5Economy(config, signal) {
        if (state.economyDone) return;
        if (config.economyAnchor === false || typeof generateEconomyAnchor !== 'function') {
            state.economyDone = true;
            return;
        }

        const generated = await withSingleAutoRetry('Stage 5/8 — Economy anchor', async () => {
            setOperation('Stage 5/8 — Calibrating world economy…');
            return generateEconomyAnchor({
                genre: config.genre,
                premise: config.premise || '',
                extraInstructions: config.worldInstructions || '',
                characterTheme: config.characterTheme,
                connectionSettings: config.connections?.world || null,
                signal,
            });
        }, signal);

        assertSafe(signal);
        const isObj = generated && typeof generated === 'object' && !Array.isArray(generated);
        const normalized = String(isObj ? (generated.economyAnchor ?? generated.content ?? '') : (generated || '')).trim();
        const economySchema = isObj ? (generated.economySchema ?? null) : null;
        if (normalized) {
            await saveEconomyAnchor({ chatId: state.chatId, economyAnchor: normalized, economySchema });
            assertSafe(signal);
        }
        state.economyAnchor = normalized;
        state.economyDone = true;
        notify();
    }

    async function runStage6Scenario(config, signal, { force = false } = {}) {
        const key = scenarioKeyFor(config);
        if (!force && state.scenario && !state.scenarioStale && state.scenarioFingerprint === key) return;

        const scenario = await withSingleAutoRetry('Stage 6/8 — Scenario generation', async () => {
            setOperation('Stage 6/8 — Generating initial scenario…');
            return generateScenario({
                genre: config.genre,
                premise: config.premise || '',
                startingCircumstances: config.startingCircumstances || '',
                extraInstructions: config.adventureInstructions || '',
                economyAnchor: state.economyAnchor || '',
                connectionSettings: config.connections?.scenario || null,
                signal,
            });
        }, signal);

        assertSafe(signal);
        state.scenario = scenario;
        state.scenarioFingerprint = key;
        state.scenarioStale = false;
        if (!state.character) state.characterStale = true;
        notify();
    }

    async function runStage7Character(config, signal) {
        if (state.character) return;
        const connectToWorld = config.connectToWorld !== false;
        let openingLoreEntries = [];
        if (connectToWorld && state.scenario?.referenceIds?.length) {
            setOperation('Stage 7/8 — Loading opening lore for character creation…');
            openingLoreEntries = await readLoreEntries(state.scenario.referenceIds);
            assertSafe(signal);
        }

        setOperation('Stage 7/8 — Creating player character…');
        const created = await createCharacter({
            session: state.session,
            genre: config.genre,
            character: config.character || {},
            connectToWorld,
            economyAnchor: state.economyAnchor || '',
            scenario: connectToWorld ? state.scenario : null,
            openingLoreEntries: connectToWorld ? openingLoreEntries : [],
            connectionSettings: config.connections?.character || null,
            signal,
        });
        assertSafe(signal);

        setOperation('Stage 7/8 — Writing Lorebook Agent Player Card…');
        const bio = await createPlayerCard({
            charName: created.charName,
            wordCount: created.wordCount,
            character: config.character || {},
            connectToWorld,
            scenario: connectToWorld ? state.scenario : null,
            openingLoreEntries: connectToWorld ? openingLoreEntries : [],
            connectionSettings: config.connections?.character || null,
            signal,
        });
        assertSafe(signal);
        if (!bio) throw Object.assign(new Error('Player Card generation returned empty.'), { code: 'EMPTY_PLAYER_CARD' });

        const ok = await commitPlayerCard(created.charName, bio, created.wordCount);
        assertSafe(signal);
        if (!ok) throw Object.assign(new Error('Could not add Player Card — no active chat.'), { code: 'PLAYER_CARD_COMMIT_FAILED' });

        state.character = {
            charName: created.charName,
            bio,
            wordCount: created.wordCount,
            memo: created.memo || '',
        };
        state.characterFingerprint = characterKeyFor(config);
        state.characterStale = false;
        notify();
    }

    async function runStage8Opening(config, signal) {
        if (state.openingDone) return;
        // Stage 8 is NEVER automatically retried so an opening message is never replayed.
        setOperation('Stage 8/8 — Narrating opening scene…');
        const openingLoreEntries = state.scenario?.referenceIds?.length
            ? await readLoreEntries(state.scenario.referenceIds)
            : [];
        assertSafe(signal);

        try {
            const charSummary = [
                state.character?.charName ? `Name: ${state.character.charName}` : '',
                state.character?.bio ? String(state.character.bio).slice(0, 800) : '',
            ].filter(Boolean).join('\n');
            await revealInitialWorld({
                chatId: state.chatId,
                scenario: state.scenario?.scenario || '',
                referenceIds: state.scenario?.referenceIds || [],
                characterSummary: charSummary,
            });
        } catch {
            // Opening narration proceeds even if initial map discovery fails or World Maps Alpha is off.
        }
        assertSafe(signal);

        await startOpening({
            targetChatId: state.chatId,
            scenario: state.scenario,
            character: state.character,
            connectToWorld: config.connectToWorld !== false,
            economyAnchor: state.economyAnchor || '',
            openingLoreEntries,
            openingInstructions: config.openingInstructions || '',
            signal,
        });
        assertSafe(signal);

        // Discard temporary scenario after successful opening generation so later turns stay clean.
        state.openingDone = true;
        state.scenario = null;
        state.scenarioFingerprint = '';
        state.scenarioStale = false;
        notify();
    }

    async function execute(config, { stopAfter = null, regenerateScenarioOnly = false } = {}) {
        if (state.running) return { ignored: true, state: snapshot() };
        state.running = true;
        state.startedAt = state.startedAt || now();
        state.finishedAt = null;
        state.failedStage = null;
        state.lastError = null;
        state.phase = 'running';
        abortController = new AbortController();
        const { signal } = abortController;
        notify();

        let currentStage = 'setup';
        try {
            const wantsOpening = config.generateOpening ?? (config.createCharacter !== false);
            if (!wantsOpening && config.createCharacter === false && config.generateLore === false) {
                throw new Error('Choose at least one stage.');
            }
            await ensureTargetSession(config, signal);
            if (wantsOpening && config.createCharacter === false) {
                state.character = readCharacter?.(state.chatId);
                if (!state.character) throw new Error('Select Create character or open a chat with a character.');
                config = { ...config, connectToWorld: true, adventureInstructions: [
                    config.adventureInstructions, state.character.charName, state.character.bio || state.character.memo,
                ].filter(Boolean).join('\n').slice(0, 4000) };
            }

            if (config.createCharacter !== false) {
                const character = { ...config.character };
                if (character.className === '__none__') {
                    // Explicit freeform choice: never roll or force a stock archetype.
                } else if ((!character.className || character.className === '__random__') && rollArchetype) {
                    if (!rolledArchetypes.has(config.genre)) {
                        rolledArchetypes.set(config.genre, rollArchetype(config.genre));
                    }
                    character.className = rolledArchetypes.get(config.genre);
                }
                const archetype = character.className === '__random__' || character.className === '__none__' ? '' : character.className;
                const setup = normalizeInstantActionInstructions(character.instructions);
                const characterTheme = config.guideWorldWithCharacter === true ? [
                    archetype ? `Archetype: ${archetype}` : '',
                    setup ? `Initial setup: ${setup}` : '',
                ].filter(Boolean).join('\n') : undefined;
                config = { ...config, character, characterTheme };
            }

            if (regenerateScenarioOnly) {
                currentStage = 'scenario';
                await runStage6Scenario(config, signal, { force: true });
                state.phase = state.character ? 'checkpoint-character' : 'checkpoint-scenario';
                state.currentOperation = 'Scenario regenerated — review before continuing.';
                return { ok: true, paused: true, state: snapshot() };
            }

            if (config.generateLore !== false && config.loreInstruction) {
                currentStage = 'lore';
                if (state.committedLore !== config.loreInstruction) {
                    await assertScopeSafe(signal);
                    setOperation('Generating campaign lore…');
                    await generateLore({ instruction: config.loreInstruction, targetChatId: state.chatId, signal });
                    state.committedLore = config.loreInstruction;
                    await assertScopeSafe(signal);
                    await refreshManifest();
                }
            } else if (config.generateLore !== false) {
                currentStage = 'import';
                await runStage2Import(config, signal);

                currentStage = 'entities';
                await runStage3Entities(config, signal);

                currentStage = 'integration';
                await runStage4Integration(config, signal);

                currentStage = 'economy';
                await runStage5Economy(config, signal);
            }

            if (config.createCharacter === false && !wantsOpening) {
                state.phase = 'completed';
                state.finishedAt = now();
                state.currentOperation = 'Campaign lore ready.';
                return { ok: true, completed: true, worldOnly: true, state: snapshot() };
            }

            if (wantsOpening || config.generateLore !== false) {
                currentStage = 'scenario';
                await runStage6Scenario(config, signal);
            }

            if (stopAfter === 'scenario' || (state.scenario && config.reviewBeforeContinuing && !state.character && stopAfter !== 'character' && stopAfter !== 'opening')) {
                state.phase = 'checkpoint-scenario';
                state.currentOperation = 'Checkpoint 1 — Review world and scenario before creating your character.';
                return { ok: true, paused: true, checkpoint: 'post-scenario', state: snapshot() };
            }

            currentStage = 'character';
            if (config.createCharacter !== false) await runStage7Character(config, signal);
            if (!wantsOpening) {
                state.phase = 'completed';
                state.finishedAt = now();
                state.currentOperation = 'Character ready.';
                return { ok: true, completed: true, state: snapshot() };
            }

            if (stopAfter === 'character' || (config.reviewBeforeContinuing && stopAfter !== 'opening')) {
                state.phase = 'checkpoint-character';
                state.currentOperation = 'Checkpoint 2 — Review your character before opening narration.';
                return { ok: true, paused: true, checkpoint: 'post-character', state: snapshot() };
            }

            if (config.deferOpening && stopAfter !== 'opening') {
                state.phase = 'checkpoint-character';
                state.currentOperation = 'World installed — review the adventure, then choose Begin Opening when you are ready.';
                return { ok: true, paused: true, checkpoint: 'post-character', state: snapshot() };
            }

            currentStage = 'opening';
            await runStage8Opening(config, signal);

            state.phase = 'completed';
            state.finishedAt = now();
            state.currentOperation = `Adventure started — ${state.character?.charName || 'Ready'}`;
            return { ok: true, completed: true, state: snapshot() };
        } catch (error) {
            if (isAbortError(error)) {
                state.phase = 'cancelled';
                state.currentOperation = 'Cancelled — committed lore has been kept.';
                state.lastError = null;
                return { ok: false, cancelled: true, state: snapshot() };
            }
            state.phase = 'failed';
            state.failedStage = {
                stage: currentStage,
                message: error?.message || String(error),
                code: error?.code || 'ADVENTURE_WIZARD_FAILED',
            };
            state.lastError = state.failedStage.message;
            state.currentOperation = `Stopped at ${currentStage}: ${state.failedStage.message}`;
            return { ok: false, error, failedStage: state.failedStage, state: snapshot() };
        } finally {
            state.running = false;
            abortController = null;
            notify();
        }
    }

    return {
        getState: snapshot,
        isRunning: () => state.running,
        reset: () => {
            if (state.running) return false;
            abortController?.abort();
            abortController = null;
            Object.assign(state, {
                running: false, startedAt: null, finishedAt: null, currentOperation: '', phase: 'idle',
                chatId: null, scopeId: null, session: null, committedLore: '', importDone: false, importFingerprint: '',
                importedIds: [], importArtwork: null, generatedEntities: [], generatedCounts: { LOC: 0, FAC: 0, NPC: 0 },
                requestedCounts: { LOC: 4, FAC: 2, NPC: 6 }, entitiesDone: false, integrationDone: false,
                integratedEntityCount: 0, economyDone: false, economyAnchor: '', scenario: null,
                scenarioFingerprint: '', scenarioStale: false, character: null, characterFingerprint: '',
                characterStale: false, openingDone: false, failedStage: null, lastError: null,
            });
            rolledArchetypes.clear();
            notify();
            return true;
        },
        cancel,
        noteUpstreamChange,
        updateScenarioDraft,
        runFull: config => execute(config),
        continueFromCheckpoint: (config, target = null) => {
            if (state.phase === 'checkpoint-scenario') {
                return execute(config, { stopAfter: config.reviewBeforeContinuing ? 'character' : 'opening' });
            }
            if (state.phase === 'checkpoint-character') {
                return execute(config, { stopAfter: 'opening' });
            }
            return execute(config, { stopAfter: target });
        },
        retryFailedStage: config => {
            const stage = state.failedStage?.stage;
            const stopAfter = stage === 'opening'
                ? 'opening'
                : stage === 'character'
                    ? (config.reviewBeforeContinuing ? 'character' : 'opening')
                    : (state.character ? 'opening' : null);
            return execute(config, { stopAfter });
        },
        regenerateScenario: config => execute(config, { regenerateScenarioOnly: true }),
        resetWorldMapLocations: () => {
            state.generatedEntities = state.generatedEntities.filter(
                entry => entry?.category !== 'LOC' && !String(entry?.id || '').startsWith('LOC:'),
            );
            state.generatedCounts.LOC = 0;
            state.entitiesDone = false;
            if (state.integratedEntityCount > state.generatedEntities.length) {
                state.integrationDone = false;
                state.integratedEntityCount = 0;
            }
            if (state.phase === 'completed' || state.phase === 'failed') {
                state.phase = 'idle';
            }
            void refreshManifest().catch(() => {});
            notify();
        },
    };
}
