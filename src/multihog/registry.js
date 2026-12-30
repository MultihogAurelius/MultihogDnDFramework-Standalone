import { adventureGeography } from './world-map.js';
import { validateAdventureEntitiesCommitInput } from './adventure-generation.js';
import { getChatStateRepository } from '../chat-state/registry.js';
import { getLorebookRepository } from '../lorebooks/registry.js';
import { getAllUserHandles, getUserDirectories } from '../users.js';
import { MultihogStateError } from './errors.js';
import { GenerationCoordinator } from './generation-coordinator.js';
import { createWorldSimulationRuntime } from './world-simulation.js';
import { WorldSimulationScheduler } from './world-simulation-scheduler.js';
import { createProviderDispatcher } from './provider-dispatch.js';
import { migrateCombatDefaults, migrateMapEvolutionDefaults, MultihogRepository } from './repository.js';
import { getAppStateRepository } from '../app-state/registry.js';
import { assertUserStateAvailable } from '../user-state/initialization.js';

const repositories = new Map();
const coordinators = new Map();
const worldRuntimes = new Map();
const worldSchedulers = new Map();
const failures = new Map();

export async function initializeMultihog() {
    const { readSecret } = await import('../endpoints/secrets.js');
    const { getNarratorRecallProvider } = await import('../plugin-loader.js');
    for (const handle of await getAllUserHandles()) {
        const directories = getUserDirectories(handle);
        try {
            const app = getAppStateRepository(directories.root);
            await migrateCombatDefaults(app);
            await migrateMapEvolutionDefaults(app);
            initializeMultihogRoot(directories.root, { directories, readSecret, getNarratorRecallProvider });
            console.log(`[Multihog] First-party runtime ready for ${handle}.`);
        } catch (error) {
            failures.set(directories.root, error);
            console.error(`[Multihog] Recovery mode for ${handle}. Writes are blocked.`, error);
        }
    }
}

export function initializeMultihogRoot(userRoot, options = {}) {
    const priorFailure = failures.get(userRoot);
    if (priorFailure) throw priorFailure;
    if (repositories.has(userRoot)) return repositories.get(userRoot);
    let repository = null, coordinator = null, worldScheduler = null;
    try {
        assertUserStateAvailable(userRoot);
        repository = new MultihogRepository(userRoot);
        repositories.set(userRoot, repository);
        const directories = options.directories || null;
        let chats = options.chats || null;
        if (!chats && directories) {
            try { chats = getChatStateRepository(directories); } catch { chats = null; }
        }
        let lore = options.lore || null;
        if (!lore && directories) {
            try { lore = getLorebookRepository(directories.root, directories.worlds); } catch { lore = null; }
        }
        const readSecret = options.readSecret;
        const provider = options.provider ?? (directories && readSecret
            ? createProviderDispatcher({
                directories,
                readSecret,
                onIoLog: entry => repository.recordLlmIoLogForRequest(entry),
            })
            : null);
        coordinator = new GenerationCoordinator(repository, {
            chats,
            lore,
            provider,
            directories,
            tools: options.tools,
            readSecret,
            imageFetch: options.imageFetch,
            getNarratorRecallProvider: options.getNarratorRecallProvider,
        });
        coordinator.start();
        coordinators.set(userRoot, coordinator);
        if (lore && options.worldScheduler !== false) {
            const app = getAppStateRepository(userRoot);
            const worldRuntime = createWorldSimulationRuntime({ database: repository.database, repository, lore, app,
                userRoot, testHooks: options.testHooks || {} });
            worldScheduler = new WorldSimulationScheduler({ runtime: worldRuntime, coordinator,
                pollIntervalMs: options.worldPollIntervalMs });
            worldRuntimes.set(userRoot, worldRuntime);
            worldSchedulers.set(userRoot, worldScheduler);
            worldScheduler.start();
        }
        failures.delete(userRoot);
        return repository;
    } catch (error) {
        try { worldScheduler?.stop(); } catch { /* best-effort startup cleanup */ }
        try { coordinator?.stop(); } catch { /* best-effort startup cleanup */ }
        worldSchedulers.delete(userRoot);
        worldRuntimes.delete(userRoot);
        coordinators.delete(userRoot);
        repositories.delete(userRoot);
        try { repository?.close(); } catch { /* the original initialization error is authoritative */ }
        failures.set(userRoot, error);
        throw error;
    }
}

export function getMultihogCoordinator(userRoot) {
    getMultihogRepository(userRoot);
    return coordinators.get(userRoot) || null;
}

export function getMultihogWorldRuntime(userRoot) {
    getMultihogRepository(userRoot);
    return worldRuntimes.get(userRoot) || null;
}

export function getMultihogRepository(userRoot) {
    const failure = failures.get(userRoot);
    if (failure) {
        throw new MultihogStateError('The Multihog runtime is in recovery mode.', 'DATABASE_UNAVAILABLE', 503, {
            reason: failure.message,
        });
    }
    const repository = repositories.get(userRoot);
    if (repository) return repository;
    return initializeMultihogRoot(userRoot);
}

export function getMultihogStatus(userRoot) {
    const failure = failures.get(userRoot);
    if (failure) return { healthy: false, writable: false, databasePath: null, error: failure.message };
    const repository = repositories.get(userRoot);
    return repository?.getStatus() || {
        healthy: false,
        writable: false,
        databasePath: null,
        error: 'Multihog has not initialized.',
    };
}

export async function commitAdventureBatch(directories, body) {
    const repository = getMultihogRepository(directories.root);
    const input = validateAdventureEntitiesCommitInput(body);
    const lore = getLorebookRepository(directories.root, directories.worlds);
    const plan = await adventureGeography({ ...coordinators.get(directories.root), repository, lore }, input);
    getChatStateRepository(directories).validateLoadedChat({
        chatId: body.chatId, expectedRevision: body.expectedChatRevision, loadToken: body.loadToken,
    });
    return repository.commitAdventureEntities(body, lore, plan);
}

export function requestWorldMap(userRoot, request) {
    getMultihogRepository(userRoot);
    return coordinators.get(userRoot).worldMap(request);
}

export function abortUtilityGeneration(userRoot, runId, mutationId) {
    const coordinator = coordinators.get(userRoot);
    if (!coordinator) {
        return getMultihogRepository(userRoot).abortUtilityRun({ runId, mutationId });
    }
    return coordinator.abortUtility(runId, mutationId);
}

export function abortImageGeneration(userRoot, request) {
    const coordinator = coordinators.get(userRoot);
    return coordinator ? coordinator.abortImage(request)
        : getMultihogRepository(userRoot).images.control({ ...request, action: 'abort' });
}

export function abortNarratorGeneration(userRoot, runId, options) {
    const coordinator = coordinators.get(userRoot);
    return coordinator ? coordinator.abortGeneration(runId, options) : getMultihogRepository(userRoot).abortGeneration(runId, options);
}

export function readNarratorPreview(userRoot, runId) {
    return coordinators.get(userRoot)?.readNarratorPreview(runId);
}

export function readAgentPreviews(userRoot, runId) {
    return coordinators.get(userRoot)?.readAgentPreviews(runId) || [];
}

export function signalTurnCancellation(userRoot, runIds) {
    coordinators.get(userRoot)?.signalCancellation(runIds);
}

export function commitRuntimePower(userRoot, input) {
    const coordinator = coordinators.get(userRoot);
    return coordinator ? coordinator.commitRuntimePower(input) : getMultihogRepository(userRoot).commitRuntimePower(input);
}

export function closeMultihogRepository(userRoot) {
    worldSchedulers.get(userRoot)?.stop();
    worldSchedulers.delete(userRoot);
    worldRuntimes.delete(userRoot);
    coordinators.get(userRoot)?.stop();
    coordinators.delete(userRoot);
    repositories.get(userRoot)?.close();
    repositories.delete(userRoot);
    failures.delete(userRoot);
}

export function closeAllMultihogRepositories() {
    for (const scheduler of worldSchedulers.values()) scheduler.stop();
    worldSchedulers.clear();
    worldRuntimes.clear();
    for (const coordinator of coordinators.values()) coordinator.stop();
    coordinators.clear();
    for (const repository of repositories.values()) repository.close();
    repositories.clear();
    failures.clear();
}
