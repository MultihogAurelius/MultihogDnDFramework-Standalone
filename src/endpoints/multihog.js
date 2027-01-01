import express from 'express';
import { getChatStateRepository } from '../chat-state/registry.js';

import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { MultihogStateError } from '../multihog/errors.js';
import { simulationBranches, simulationTimeline } from '../multihog/simulation-timeline.js';
import { companionRunStatus } from '../multihog/companion-run.js';
import { pilotPreview } from '../../public/scripts/multihog/spectator-pilot.js';
import { openEventStream, startPreviewFrames, writeEvent } from '../multihog/generation-event-stream.js';
import { readConnectionCatalog } from '../multihog/connection-catalog.js';
import { readNativeGenerationProfile } from '../multihog/native-profile-capture.js';
import { getLorebookRepository } from '../lorebooks/registry.js';
import { getAppStateRepository } from '../app-state/registry.js';
import {
    createWorldLibrary, deleteWorldLibrary, duplicateWorldLibrary, exportCampaignWorld, exportIndependentWorld, importWorldLibrary, launchWorldLibrary,
    listWorldLibrary, previewWorldLibrary, renameWorldLibrary,
} from '../multihog/world-library.js';
import { commitAdventureBatch, requestWorldMap, abortImageGeneration, abortUtilityGeneration, commitRuntimePower, getMultihogRepository, getMultihogStatus, getMultihogCoordinator, getMultihogWorldRuntime } from '../multihog/registry.js';
import { createWorldSimulationRuntime, NATIVE_WORLD_PROFILE_ID } from '../multihog/world-simulation.js';
import { DOCUMENT_TYPES, SINGLETON_DOCUMENT_KEY } from '../app-state/document-types.js';
import { runWorldSimulationTick } from '../multihog/world-simulation-worker.js';
import { listArchitectCharacterCards } from '../multihog/map-architect-character-references.js';
import {
    commitPilotTurn,
    configureSpectator,
    controlSpectator,
    getSpectatorStatus,
    requestPilotDecision,
} from '../multihog/spectator-service.js';

export const router = express.Router();

function repositoryFor(request) {
    return getMultihogRepository(request.user.directories.root);
}

function simulationRuntimeFor(request) {
    const root = request.user.directories.root;
    const repository = repositoryFor(request);
    const registered = getMultihogWorldRuntime(root);
    if (registered) return registered;
    return createWorldSimulationRuntime({
        database: repository.database, repository, userRoot: root,
        lore: getLorebookRepository(root, request.user.directories.worlds),
        app: getAppStateRepository(root),
    });
}

function libraryOwner(body = {}, { directories, chats } = {}) {
    if (body.kind === 'group' || body.is_group || body.groupId || body.group_id) {
        throw new MultihogStateError('Group chats are unsupported.', 'GROUP_CHAT_UNSUPPORTED', 400);
    }
    const ownerKey = String(body.ownerKey || body.avatar_url || '').replace(/\.png$/i, '');
    if (!ownerKey || ownerKey.length > 255 || /[/\\\x00]/.test(ownerKey)) {
        throw new MultihogStateError('Choose a valid Narrator owner.', 'INVALID_NARRATOR_OWNER', 400);
    }
    if (chats?.resolveOwner('character', ownerKey)) return ownerKey;
    const { cards } = listArchitectCharacterCards(directories);
    if (!cards.some(card => card.externalKey === ownerKey)) {
        throw new MultihogStateError('The selected Narrator is not available.', 'INVALID_NARRATOR_OWNER', 400);
    }
    return ownerKey;
}

function sendError(response, error) {
    let status = error instanceof MultihogStateError ? error.status : Number(error?.status || 0);
    let code = error.code || 'MULTIHOG_ERROR';
    let message = error.message;
    if (!status && error?.code === 'UNSAFE_WORLD_REFERENCE') {
        status = 409;
        code = error.code;
    } else if (!status && error instanceof TypeError) {
        status = 400;
        code = 'INVALID_REQUEST';
    } else if (!status) {
        status = 500;
    }
    if (status >= 500) {
        console.error('[Multihog]', error);
        code = 'MULTIHOG_ERROR';
        message = 'Internal server error';
    }
    response.set('Cache-Control', 'no-store').status(status).json({
        error: message,
        code,
        details: status >= 500 ? undefined : error.details,
    });
}

router.use('/worlds', (_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
});

router.get('/status', (request, response) => {
    response.json(getMultihogStatus(request.user.directories.root));
});

router.post('/bootstrap', (request, response) => {
    try {
        response.json(repositoryFor(request).bootstrap(String(request.body?.chatId || '')));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/worlds/list', (request, response) => {
    try {
        response.set('Cache-Control', 'no-store').json({ worlds: listWorldLibrary(getAppStateRepository(request.user.directories.root)) });
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/preview', (request, response) => {
    try {
        const body = request.body || {};
        response.set('Cache-Control', 'no-store').json(previewWorldLibrary(getAppStateRepository(request.user.directories.root),
            body.worldId, { expectedRevision: body.expectedRevision }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/export', (request, response) => {
    try {
        const body = request.body || {};
        response.json(exportCampaignWorld({
            app: getAppStateRepository(request.user.directories.root), repository: repositoryFor(request),
            chatId: body.chatId, title: body.name || body.title, mutationId: body.mutationId,
            expected: {
                chatRevision: body.expectedChatRevision, scopeRevision: body.expectedScopeRevision,
                globalRevision: body.expectedGlobalRevision,
                componentRevisions: body.componentRevisions, bookRevisions: body.bookRevisions,
            },
            validateSource: () => getChatStateRepository(request.user.directories).validateLoadedChat({
                chatId: body.chatId, expectedRevision: body.expectedChatRevision, loadToken: body.loadToken,
            }),
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/create', (request, response) => {
    try {
        const body = request.body || {};
        response.json(createWorldLibrary(getAppStateRepository(request.user.directories.root), {
            title: body.title, mutationId: body.mutationId, premise: body.premise, time: body.time,
            regionCount: body.regionCount, sitesPerRegion: body.sitesPerRegion, mapFlavor: body.mapFlavor, lore: body.lore,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/import', (request, response) => {
    try {
        const body = request.body || {};
        response.json(importWorldLibrary(getAppStateRepository(request.user.directories.root),
            body.package || body.world || (body.format ? body : null), { title: body.name || body.title, mutationId: body.mutationId }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/start', (request, response) => {
    try {
        const body = request.body || {};
        response.json(simulationRuntimeFor(request).create({
            libraryWorldId: body.libraryWorldId || body.worldId,
            expectedLibraryRevision: body.expectedLibraryRevision ?? body.expectedWorldRevision,
            mutationId: body.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/list', (request, response) => {
    try { response.json({ simulations: simulationRuntimeFor(request).list() }); }
    catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/delete', (request, response) => {
    try {
        const body = request.body || {};
        response.json(simulationRuntimeFor(request).delete({
            worldId: body.worldId || body.simulationId,
            expectedRevision: body.expectedRevision ?? body.expectedWorldRevision,
            mutationId: body.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/status', (request, response) => {
    try {
        const body = request.body || {};
        response.json(simulationRuntimeFor(request).get(body.worldId || body.simulationId,
            { expectedRevision: body.expectedRevision, includeChart: body.includeChart === true }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/profiles', (request, response) => {
    try {
        const repository = repositoryFor(request);
        const profiles = repository.listGenerationProfiles();
        let native = null;
        try {
            const app = getAppStateRepository(request.user.directories.root);
            const document = app.getDocument(DOCUMENT_TYPES.NATIVE_SETTINGS, SINGLETON_DOCUMENT_KEY);
            if (document) {
                const captured = readNativeGenerationProfile(repository, { expectedRevision: Number(document.revision) });
                native = { id: NATIVE_WORLD_PROFILE_ID, name: 'Native connection', provider: captured.provider,
                    config: captured.config, secretRefs: captured.secretRefs, revision: Number(document.revision), native: true };
            }
        } catch { /* A native fallback is optional when native settings are unavailable. */ }
        response.json({ profiles: [...profiles, ...(native && !profiles.some(profile => profile.id === NATIVE_WORLD_PROFILE_ID) ? [native] : [])] });
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/schedule/status', (request, response) => {
    try {
        const body = request.body || {};
        response.json({ schedule: simulationRuntimeFor(request).getSchedule(body.worldId || body.simulationId) });
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/schedule', (request, response) => {
    try {
        const body = request.body || {};
        const schedule = simulationRuntimeFor(request).setSchedule({
            worldId: body.worldId || body.simulationId,
            expectedWorldRevision: body.expectedWorldRevision ?? body.expectedRevision,
            expectedScheduleRevision: body.expectedScheduleRevision,
            mutationId: body.mutationId,
            enabled: body.enabled,
            advanceMinutes: body.advanceMinutes,
            intervalMs: body.intervalMs,
            profileId: body.profileId,
            expectedProfileRevision: body.expectedProfileRevision,
            options: body.options || {},
        });
        response.json({ schedule });
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/tick', async (request, response) => {
    try {
        const body = request.body || {};
        const runtime = simulationRuntimeFor(request);
        const worldId = body.worldId || body.simulationId;
        const queued = runtime.queueTick({
            worldId, expectedRevision: body.expectedRevision, mutationId: body.mutationId,
            profileId: body.profileId, expectedProfileRevision: body.expectedProfileRevision, options: body.options || {},
        });
        const result = await runWorldSimulationTick({
            runtime, coordinator: getMultihogCoordinator(request.user.directories.root), worldId,
            jobId: queued.jobId, runId: queued.runId,
        });
        const run = result.run || runtime.getGenerationRun(queued.runId);
        response.json({ ...queued, result: { ...result, run } });
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/cancel', (request, response) => {
    try {
        const body = request.body || {};
        response.json(simulationRuntimeFor(request).cancelActiveTick({
            worldId: body.worldId || body.simulationId,
            expectedRevision: body.expectedRevision ?? body.expectedWorldRevision,
            mutationId: body.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.get('/worlds/simulation/stream', (request, response) => {
    try {
        const worldId = String(request.query?.worldId || '');
        if (!worldId) {
            response.status(400).json({ error: 'worldId is required.' });
            return;
        }
        const runtime = simulationRuntimeFor(request);
        response.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        response.flushHeaders?.();
        const send = payload => {
            if (!response.writableEnded) response.write(`data: ${JSON.stringify(payload)}\n\n`);
        };
        const initial = runtime.getLiveProgress(worldId);
        if (initial) send(initial);
        const unsubscribe = runtime.subscribeLiveProgress(worldId, send);
        const keepalive = setInterval(() => {
            if (!response.writableEnded) response.write(': keepalive\n\n');
        }, 15000);
        keepalive.unref?.();
        request.on('close', () => {
            clearInterval(keepalive);
            unsubscribe();
        });
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/forum', (request, response) => {
    try {
        const { worldId, expectedRevision, mutationId, enabled, knowledgeBoundary, dedicated } = request.body || {};
        response.set('Cache-Control', 'no-store').json(simulationRuntimeFor(request).setForum({
            worldId, expectedRevision, mutationId, enabled,
            ...(knowledgeBoundary !== undefined ? { knowledgeBoundary: Boolean(knowledgeBoundary) } : {}),
            ...(dedicated !== undefined ? { dedicated: Boolean(dedicated) } : {}),
        }));
    } catch (error) { sendError(response, error); }
});

router.get('/worlds/simulation/forum/stream', (request, response) => {
    try {
        const worldId = String(request.query?.worldId || '');
        const runtime = simulationRuntimeFor(request);
        const requestedCursor = request.get('Last-Event-ID');
        const after = requestedCursor && /^(0|[1-9]\d*)$/.test(requestedCursor) ? Number(requestedCursor) : null;
        const initial = runtime.readForum(worldId, Number.isSafeInteger(after) ? after : null);
        let cursor = initial.sequence;
        openEventStream(response);
        response.setTimeout?.(0);
        writeEvent(response, 'forum', initial, cursor);
        const unsubscribe = runtime.subscribeForum(worldId, () => {
            if (response.writableEnded) return;
            if (response.writableNeedDrain) { response.end(); return; }
            try {
                const next = runtime.readForum(worldId, cursor);
                cursor = next.sequence;
                writeEvent(response, 'forum', next, cursor);
            } catch {
                writeEvent(response, 'forum-unavailable', {});
                response.end();
            }
        });
        const heartbeat = setInterval(() => {
            if (response.writableNeedDrain) response.end();
            else if (!response.writableEnded) response.write(': keepalive\n\n');
        }, 15000);
        heartbeat.unref?.();
        response.once('close', () => {
            clearInterval(heartbeat);
            unsubscribe();
        });
    } catch (error) {
        if (response.headersSent) response.end();
        else sendError(response, error);
    }
});

router.post('/worlds/simulation/timeline', (request, response) => {
    try {
        const body = request.body || {};
        response.json({ timeline: simulationRuntimeFor(request).timeline(body.worldId || body.simulationId, {
            limit: body.limit, includePayload: body.includePayload === true,
        }) });
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/simulation/export', (request, response) => {
    try {
        const body = request.body || {};
        response.json(exportIndependentWorld({
            app: getAppStateRepository(request.user.directories.root), repository: repositoryFor(request),
            worldId: body.worldId || body.simulationId, title: body.name || body.title, mutationId: body.mutationId,
            expected: {
                worldRevision: body.expectedWorldRevision ?? body.expectedRevision,
                scopeRevision: body.expectedScopeRevision, globalRevision: body.expectedGlobalRevision,
                componentRevisions: body.componentRevisions, bookRevisions: body.bookRevisions,
            },
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/launch', (request, response) => {
    try {
        const body = request.body || {};
        if (body.reuseFreshChat !== undefined && typeof body.reuseFreshChat !== 'boolean') {
            throw new MultihogStateError('reuseFreshChat must be a boolean.', 'INVALID_WORLD_TARGET', 400);
        }
        const reuseFreshChat = body.reuseFreshChat === true;
        if (reuseFreshChat && !body.chatId) {
            throw new MultihogStateError('reuseFreshChat requires the fresh chat UUID.', 'INVALID_WORLD_TARGET', 400);
        }
        const chats = getChatStateRepository(request.user.directories);
        response.json(launchWorldLibrary({
            app: getAppStateRepository(request.user.directories.root),
            chats,
            lore: getLorebookRepository(request.user.directories.root, request.user.directories.worlds),
            worldId: body.worldId, expectedWorldRevision: body.expectedWorldRevision,
            ownerKey: libraryOwner(body, { directories: request.user.directories, chats }), name: body.name, mutationId: body.mutationId,
            ...(reuseFreshChat ? {
                reuseChatId: body.chatId, expectedChatRevision: body.expectedChatRevision, loadToken: body.loadToken,
            } : { chatId: body.chatId }),
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/rename', (request, response) => {
    try {
        const body = request.body || {};
        response.json(renameWorldLibrary(getAppStateRepository(request.user.directories.root), body.worldId, {
            title: body.name || body.title, expectedRevision: body.expectedRevision, mutationId: body.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/duplicate', (request, response) => {
    try {
        const body = request.body || {};
        response.json(duplicateWorldLibrary(getAppStateRepository(request.user.directories.root), body.worldId, {
            title: body.name || body.title, expectedRevision: body.expectedRevision, mutationId: body.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/worlds/delete', (request, response) => {
    try {
        const body = request.body || {};
        response.json(deleteWorldLibrary(getAppStateRepository(request.user.directories.root), body.worldId, {
            expectedRevision: body.expectedRevision, mutationId: body.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/tracker/clear', (request, response) => {
    try { response.json(repositoryFor(request).clearTracker(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/prompts/release/inspect', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectPromptRelease(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/prompts/release/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitPromptRelease(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/prompts/reset', (request, response) => {
    try { response.json(repositoryFor(request).resetPrompts(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/npc-card/preferences/inspect', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectNpcCardPreferences(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/tracker/modules/inspect', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectTrackerModules(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/tracker/modules/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitTrackerModuleIntent(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/npc-card/preferences/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitNpcCardPreferences(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/world/history/inspect', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectWorldHistory(request.body || {},
        getLorebookRepository(request.user.directories.root, request.user.directories.worlds))); }
    catch (error) { sendError(response, error); }
});

router.post('/world/history/purge', (request, response) => {
    try { response.json(repositoryFor(request).purgeWorldHistory(request.body || {},
        getLorebookRepository(request.user.directories.root, request.user.directories.worlds))); }
    catch (error) { sendError(response, error); }
});

router.post('/maps/world', async (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(await requestWorldMap(request.user.directories.root, request.body || {})); } catch (error) { sendError(response, error); }
});

router.post('/maps/inspect', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectManualMap(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/maps/list', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).readCampaignMaps(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/evolution/sites/inspect', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectEvolutionSites(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/skeleton/sources/inspect', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectSkeletonSources(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/skeleton/sources/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitSkeletonSources(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/evolution/sites/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitEvolutionSitePreferences(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/lore/present-npcs', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).readPresentSceneNpcs(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/skeleton/entries/inspect', (request, response) => {
    try {
        response.set('Cache-Control', 'no-store').json(repositoryFor(request).inspectSkeletonCreation(request.body || {},
            getLorebookRepository(request.user.directories.root, request.user.directories.worlds)));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/skeleton/entries/create', (request, response) => {
    try {
        response.json(repositoryFor(request).commitSkeletonCreation(request.body || {},
            getLorebookRepository(request.user.directories.root, request.user.directories.worlds)));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/lore/entries/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitLoreEntryIntent(request.body || {},
        getLorebookRepository(request.user.directories.root, request.user.directories.worlds))); }
    catch (error) { sendError(response, error); }
});

router.post('/adventure/entities/commit', async (request, response) => {
    try {
        const body = request.body || {};
        getChatStateRepository(request.user.directories).validateLoadedChat({
            chatId: body.chatId, expectedRevision: body.expectedChatRevision, loadToken: body.loadToken,
        });
        response.json(await commitAdventureBatch(request.user.directories, body));
    } catch (error) { sendError(response, error); }
});

router.post('/adventure/integration/commit', (request, response) => {
    try {
        const body = request.body || {};
        getChatStateRepository(request.user.directories).validateLoadedChat({
            chatId: body.chatId, expectedRevision: body.expectedChatRevision, loadToken: body.loadToken,
        });
        const lore = getLorebookRepository(request.user.directories.root, request.user.directories.worlds);
        response.json(repositoryFor(request).commitAdventureIntegration(body, lore));
    } catch (error) { sendError(response, error); }
});

router.post('/evolution/sandbox/commit', (request, response) => {
    try {
        response.json(repositoryFor(request).commitEvolutionSandbox(request.body || {},
            getLorebookRepository(request.user.directories.root, request.user.directories.worlds)));
    } catch (error) { sendError(response, error); }
});

router.post('/evolution/timeline', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(simulationTimeline(repositoryFor(request), String(request.body?.chatId || ''))); }
    catch (error) { sendError(response, error); }
});

router.post('/evolution/branches', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(simulationBranches(repositoryFor(request), String(request.body?.chatId || ''))); }
    catch (error) { sendError(response, error); }
});

router.post('/evolution/history/list', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).listEvolutionHistory(String(request.body?.chatId || ''))); }
    catch (error) { sendError(response, error); }
});

for (const action of ['undo', 'redo', 'clear']) router.post(`/evolution/history/${action}`, (request, response) => {
    try { response.json(repositoryFor(request).changeEvolutionHistory({ ...request.body, action },
        getLorebookRepository(request.user.directories.root, request.user.directories.worlds))); }
    catch (error) { sendError(response, error); }
});

router.post('/tracker/history/list', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).listTrackerHistory(String(request.body?.chatId || ''))); }
    catch (error) { sendError(response, error); }
});

for (const action of ['undo', 'redo', 'clear']) router.post(`/tracker/history/${action}`, (request, response) => {
    try {
        const result = repositoryFor(request).changeTrackerHistory({ ...request.body, action });
        let projection = null;
        if (result.loreChanged) {
            const lorebooks = getLorebookRepository(request.user.directories.root, request.user.directories.worlds);
            lorebooks.reconcileProjections();
            projection = lorebooks.getStatus();
        }
        response.json({ ...result, projection });
    } catch (error) { sendError(response, error); }
});

router.post('/configuration/reset', (request, response) => {
    try { response.json(repositoryFor(request).resetConfiguration(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/cartridges/load', (request, response) => {
    try { response.json(repositoryFor(request).loadCartridge(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/cartridges/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitCartridge(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/game-systems/approve', (request, response) => {
    try { response.json(repositoryFor(request).approveGameSystem(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/custom-modules/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitCustomModules(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/custom-modules/clear', (request, response) => {
    try { response.json(repositoryFor(request).clearCustomModules(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/custom-fields/approve', (request, response) => {
    try { response.json(repositoryFor(request).approveCustomField(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/game-systems/commit', (request, response) => {
    try { response.json(repositoryFor(request).manageGameSystem(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/map-theme/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitMapTheme(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/cyoa/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitCyoaConfiguration(request.body || {})); }
    catch (error) { sendError(response, error); }
});
router.post('/control-room/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitControlRoom(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/npc-library/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitNpcLibrary(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/npc-library/player-card', (request, response) => {
    try { response.json(repositoryFor(request).commitLibraryPlayerCard(request.body || {}, getChatStateRepository(request.user.directories))); }
    catch (error) { sendError(response, error); }
});

router.post('/npc/relationship/read', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).readNpcRelationship(request.body || {}, getChatStateRepository(request.user.directories))); }
    catch (error) { sendError(response, error); }
});
router.post('/npc/relationship/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitNpcRelationship(request.body || {}, getChatStateRepository(request.user.directories))); }
    catch (error) { sendError(response, error); }
});

router.post('/lore/definitions/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitLoreDefinition(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/runtime/power', (request, response) => {
    response.set('Cache-Control', 'no-store');
    try { response.json(commitRuntimePower(request.user.directories.root, request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/global/commit', (request, response) => {
    try {
        if (Array.isArray(request.body?.operations) && request.body.operations.some(operation =>
            String(operation?.path || '').split('.').filter(Boolean)[0] === 'enabled')) {
            throw new MultihogStateError('Master power requires its captured runtime intent.', 'RUNTIME_POWER_INTENT_REQUIRED', 410);
        }
        response.json(repositoryFor(request).commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: request.body?.expectedRevision,
            mutationId: request.body?.mutationId,
            operations: request.body?.operations,
        }));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/campaign/commit', (request, response) => {
    try {
        response.json(repositoryFor(request).commitComponent({
            restRunId: request.body?.restRunId,
            scope: 'campaign',
            scopeId: String(request.body?.chatId || ''),
            component: String(request.body?.component || ''),
            expectedRevision: request.body?.expectedRevision,
            mutationId: request.body?.mutationId,
            operations: request.body?.operations,
        }));
    } catch (error) {
        sendError(response, error);
    }
});

router.get('/events', (request, response) => {
    try {
        response.set('Cache-Control', 'no-store').json(repositoryFor(request).eventFeed({
            chatId: request.query.chatId ? String(request.query.chatId) : null,
            after: Number(request.query.after || 0),
            limit: Number(request.query.limit || 100),
        }));
    } catch (error) {
        sendError(response, error);
    }
});

router.get('/jobs/status', (request, response) => {
    try {
        response.json(repositoryFor(request).getJobsStatus({
            chatId: request.query.chatId ? String(request.query.chatId) : null,
        }));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/connections/catalog', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(readConnectionCatalog(repositoryFor(request), request.user.directories)); }
    catch (error) { sendError(response, error); }
});
router.get('/profiles', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json({ profiles: repositoryFor(request).listGenerationProfiles() }); }
    catch (error) { sendError(response, error); }
});

router.post('/profiles/save', (request, response) => {
    try { response.json(repositoryFor(request).saveGenerationProfile(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/profiles/native', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(readNativeGenerationProfile(repositoryFor(request), request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/profiles/delete', (request, response) => {
    try { response.json(repositoryFor(request).deleteGenerationProfile(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/utility/start', (request, response) => {
    try {
        const result = repositoryFor(request).queueUtilityRun(request.body || {});
        response.status(result.reused ? 200 : 202).json(result);
    } catch (error) { sendError(response, error); }
});

router.get('/companion/active', (request, response) => {
    try {
        response.set('Cache-Control', 'no-store');
        response.json({ run: companionRunStatus(repositoryFor(request).getActiveCompanionRun(String(request.query.chatId || ''))) });
    } catch (error) { sendError(response, error); }
});

router.get('/utility/:runId/preview', (request, response) => {
    try {
        const repository = repositoryFor(request);
        const run = repository.getUtilityRun(request.params.runId);
        const pilot = run.callerId === 'spectator-pilot';
        if (!pilot && run.callerId !== 'companion-turn') return response.sendStatus(404);
        if (['succeeded', 'cancelled', 'failed'].includes(run.status)) return response.sendStatus(204);
        openEventStream(response);
        let lastContent;
        const stopPreviews = startPreviewFrames(() => {
            if (response.writableNeedDrain) return;
            const content = pilot ? repository.readSpectatorPilotStream(run.id) : repository.readCompanionStream(run.id);
            if (content === lastContent) return;
            lastContent = content;
            if (pilot) {
                if (content) writeEvent(response, 'pilot:preview', { ...pilotPreview(content.content), thinking: content.reasoning });
            } else {
                writeEvent(response, 'companion:preview', content);
            }
        });
        const heartbeat = setInterval(() => {
            if (response.writableNeedDrain) return;
            response.write(': heartbeat\n\n');
            response.flush?.();
        }, 15_000);
        heartbeat.unref?.();
        response.once('close', () => {
            stopPreviews();
            clearInterval(heartbeat);
        });
    } catch (error) { sendError(response, error); }
});

router.get('/utility/:runId', (request, response) => {
    try {
        response.set('Cache-Control', 'no-store');
        response.set('ETag', false);
        response.json(companionRunStatus(repositoryFor(request).getUtilityRun(String(request.params.runId || ''))));
    } catch (error) { sendError(response, error); }
});

router.post('/utility/:runId/abort', (request, response) => {
    try {
        response.json(abortUtilityGeneration(
            request.user.directories.root,
            String(request.params.runId || ''),
            request.body?.mutationId,
        ));
    } catch (error) { sendError(response, error); }
});

router.post('/utility/:runId/retry', (request, response) => {
    try {
        response.json(repositoryFor(request).retryUtilityRun({
            runId: String(request.params.runId || ''),
            mutationId: request.body?.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/media/store', (request, response) => {
    try {
        return response.json(repositoryFor(request).images.importMedia(request.body || {}));
    } catch (error) { return sendError(response, error); }
});

router.post('/tracker/actors/rename', (request, response) => {
    try { response.json(repositoryFor(request).renameMemoActor(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/images/reference/commit', (request, response) => {
    try { response.json(repositoryFor(request).commitVisualReference(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/images/references/clear', (request, response) => {
    try { response.json(repositoryFor(request).clearVisualReferences(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/images/reference/reassign', (request, response) => {
    try { response.json(repositoryFor(request).reassignVisualReference(request.body || {})); }
    catch (error) { sendError(response, error); }
});

router.post('/images/import-url', async (request, response) => {
    try {
        response.json(await repositoryFor(request).images.importMediaFromUrl(request.body || {}));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/images/start', (request, response) => {
    try {
        response.status(202).json(repositoryFor(request).images.queue(request.body || {}));
    } catch (error) { sendError(response, error); }
});

router.post('/images/scene/trigger', (request, response) => {
    try {
        const result = repositoryFor(request).images.queueCurrentScene(request.body || {});
        response.status(result.queued ? 202 : 200).json(result);
    } catch (error) { sendError(response, error); }
});

router.get('/images/status', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).images.status()); }
    catch (error) { sendError(response, error); }
});

router.post('/images/storage/prune', (request, response) => {
    try {
        response.json(repositoryFor(request).images.pruneMedia(request.body || {}));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/images/list', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json({ jobs: repositoryFor(request).images.list(request.body || {}) }); }
    catch (error) { sendError(response, error); }
});

router.get('/images/media/:checksum', (request, response) => {
    try {
        const image = repositoryFor(request).images.media(request.params.checksum);
        response.set('Cache-Control', 'private, max-age=31536000, immutable');
        response.set('X-Content-Type-Options', 'nosniff');
        response.type(image.content_type).send(Buffer.from(image.content));
    } catch (error) { sendError(response, error); }
});

router.get('/images/jobs/:jobId', (request, response) => {
    try { response.set('Cache-Control', 'no-store').json(repositoryFor(request).images.get(request.params.jobId)); }
    catch (error) { sendError(response, error); }
});

router.post('/images/jobs/:jobId/abort', (request, response) => {
    try { response.json(abortImageGeneration(request.user.directories.root, { ...request.body, jobId: request.params.jobId })); }
    catch (error) { sendError(response, error); }
});

router.post('/images/jobs/:jobId/retry', (request, response) => {
    try { response.json(repositoryFor(request).images.control({ ...request.body, jobId: request.params.jobId, action: 'retry' })); }
    catch (error) { sendError(response, error); }
});

// Cached clients may not recreate browser-lifetime image requests.
router.post('/images/pollinations', (_request, response) => {
    response.status(410).json({ code: 'IMAGE_JOB_REQUIRED', error: 'Reload to use durable server image jobs.' });
});

router.get('/spectator/status', (request, response) => {
    try {
        response.set('Cache-Control', 'no-store');
        response.set('ETag', false);
        const repository = repositoryFor(request);
        response.json(getSpectatorStatus({
            database: repository.database,
            repository,
            chatId: String(request.query.chatId || ''),
            controllerId: request.query.controllerId ? String(request.query.controllerId) : null,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/spectator/config', (request, response) => {
    try {
        const repository = repositoryFor(request);
        const body = request.body || {};
        response.json(configureSpectator({
            database: repository.database,
            repository,
            coordinator: getMultihogCoordinator(request.user.directories.root),
            chatId: body.chatId,
            expectedSessionRevision: body.expectedSessionRevision,
            preset: body.preset,
            objective: body.objective,
            orders: body.orders,
            turnLimit: body.turnLimit,
            delayMs: body.delayMs,
            controllerId: body.controllerId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/spectator/control', (request, response) => {
    try {
        const repository = repositoryFor(request);
        const body = request.body || {};
        response.json(controlSpectator({
            database: repository.database,
            repository,
            coordinator: getMultihogCoordinator(request.user.directories.root),
            chats: getChatStateRepository(request.user.directories),
            chatId: body.chatId,
            action: body.action,
            controllerId: body.controllerId,
            expectedSessionRevision: body.expectedSessionRevision,
            expectedChatRevision: body.expectedChatRevision,
            loadToken: body.loadToken,
            takeControl: body.takeControl === true,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/spectator/decide', (request, response) => {
    try {
        const repository = repositoryFor(request);
        const body = request.body || {};
        response.status(202).json(requestPilotDecision({
            database: repository.database,
            repository,
            coordinator: getMultihogCoordinator(request.user.directories.root),
            chats: getChatStateRepository(request.user.directories),
            chatId: body.chatId,
            controllerId: body.controllerId,
            authorityEpoch: body.authorityEpoch,
            expectedSessionRevision: body.expectedSessionRevision,
            expectedOrdersRevision: body.expectedOrdersRevision,
            expectedChatRevision: body.expectedChatRevision,
            loadToken: body.loadToken,
            profileId: body.profileId,
            expectedProfileRevision: body.expectedProfileRevision,
            expectedGlobalRevision: body.expectedGlobalRevision,
            expectedCampaignRevision: body.expectedCampaignRevision,
            expectedTrackerRevision: body.expectedTrackerRevision,
            mutationId: body.mutationId,
        }));
    } catch (error) { sendError(response, error); }
});

router.post('/spectator/commit-turn', (request, response) => {
    try {
        const repository = repositoryFor(request);
        const body = request.body || {};
        response.json(commitPilotTurn({
            database: repository.database,
            repository,
            chats: getChatStateRepository(request.user.directories),
            chatId: body.chatId,
            controllerId: body.controllerId,
            authorityEpoch: body.authorityEpoch,
            pilotRunId: body.pilotRunId,
            loadToken: body.loadToken,
            profileId: body.profileId,
            agentProfileIds: body.agentProfileIds || {},
            mapDistanceMode: body.mapDistanceMode,
            combatPrefetch: body.combatPrefetch,
        }));
    } catch (error) { sendError(response, error); }
});
