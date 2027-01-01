import { multihogFetchJson } from './api-fetch.js';
import { generateUuid } from './uuid.js';

const ROOT = '/api/multihog/worlds/';

async function request(action, body, { signal, fetchImpl, errorMessage } = {}) {
    return multihogFetchJson(ROOT + action, {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
        signal,
        fetchImpl,
    }, () => errorMessage || `Could not ${action.replaceAll('/', ' ')}.`);
}

export function listSavedWorlds(options = {}) {
    return request('list', {}, options).then(result => result.worlds || []);
}

export function previewSavedWorld(worldId, expectedRevision, options = {}) {
    if (!worldId || !Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return Promise.reject(Object.assign(new Error('A saved-world UUID and revision are required.'), { code: 'REVISION_CONTRACT_REQUIRED' }));
    }
    return request('preview', { worldId, expectedRevision }, options);
}

export function exportCampaignWorldAs({ chatId, expectedChatRevision, loadToken, expectedScopeRevision, expectedGlobalRevision,
    componentRevisions, bookRevisions, name, mutationId = generateUuid(), ...options } = {}) {
    if (!chatId || !loadToken || !Number.isInteger(expectedChatRevision)) {
        return Promise.reject(Object.assign(new Error('Open the campaign and reload its revision before exporting.'), { code: 'LOAD_TOKEN_REQUIRED' }));
    }
    return request('export', {
        chatId, expectedChatRevision, loadToken, expectedScopeRevision, expectedGlobalRevision,
        componentRevisions, bookRevisions, name, mutationId,
    }, options);
}

export function createSavedWorld({ title, premise = '', time = 'Day 1, 08:00', regionCount = 1, sitesPerRegion = 1,
    mapFlavor = '', lore = '', mutationId = generateUuid(), ...options } = {}) {
    return request('create', { title, premise, time, regionCount, sitesPerRegion, mapFlavor, lore, mutationId }, options);
}

export function importSavedWorld(packageValue, { name, mutationId = generateUuid(), ...options } = {}) {
    return request('import', { package: packageValue, ...(name ? { name } : {}), mutationId }, options);
}

export function renameSavedWorld(worldId, name, expectedRevision, { mutationId = generateUuid(), ...options } = {}) {
    return request('rename', { worldId, name, expectedRevision, mutationId }, options);
}

export function duplicateSavedWorld(worldId, expectedRevision, { name, mutationId = generateUuid(), ...options } = {}) {
    return request('duplicate', { worldId, expectedRevision, ...(name ? { name } : {}), mutationId }, options);
}

export function deleteSavedWorld(worldId, expectedRevision, { mutationId = generateUuid(), ...options } = {}) {
    return request('delete', { worldId, expectedRevision, mutationId }, options);
}

export function startWorldSimulation({ libraryWorldId, expectedLibraryRevision, mutationId = generateUuid(), ...options } = {}) {
    return request('simulation/start', { libraryWorldId, expectedLibraryRevision, mutationId }, options);
}

export function listWorldSimulations(options = {}) {
    return request('simulation/list', {}, options).then(result => result.simulations || []);
}

export function deleteWorldSimulation(worldId, expectedRevision, { mutationId = generateUuid(), ...options } = {}) {
    return request('simulation/delete', { worldId, expectedRevision, mutationId }, options);
}

export function listWorldSimulationProfiles(options = {}) {
    return request('simulation/profiles', {}, options).then(result => result.profiles || []);
}

export function getWorldSimulationStatus(worldId, expectedRevision, { includeChart, ...options } = {}) {
    return request('simulation/status', { worldId, expectedRevision, includeChart }, options);
}

export function setWorldSimulationForum({ worldId, expectedRevision, enabled, knowledgeBoundary, dedicated, mutationId = generateUuid(), ...options }) {
    return request('simulation/forum', {
        worldId, expectedRevision, enabled, mutationId,
        ...(knowledgeBoundary !== undefined ? { knowledgeBoundary } : {}),
        ...(dedicated !== undefined ? { dedicated } : {}),
    }, options);
}

export function advanceWorldSimulation({ worldId, expectedRevision, profileId, expectedProfileRevision,
    options = {}, mutationId = generateUuid(), ...requestOptions } = {}) {
    return request('simulation/tick', { worldId, expectedRevision, profileId, expectedProfileRevision,
        options, mutationId }, requestOptions);
}

export function cancelWorldSimulationTick(worldId, expectedRevision, { mutationId = generateUuid(), ...options } = {}) {
    return request('simulation/cancel', { worldId, expectedRevision, mutationId }, options);
}

export function getWorldSimulationTimeline(worldId, options = {}) {
    return request('simulation/timeline', { worldId, limit: 100 }, options).then(result => result.timeline || []);
}

export function getWorldSimulationSchedule(worldId, options = {}) {
    return request('simulation/schedule/status', { worldId }, options).then(result => result.schedule || null);
}

export function setWorldSimulationSchedule({ worldId, expectedWorldRevision, expectedScheduleRevision,
    enabled, advanceMinutes, intervalMs, profileId, expectedProfileRevision, options = {}, mutationId = generateUuid(), ...requestOptions } = {}) {
    return request('simulation/schedule', { worldId, expectedWorldRevision, expectedScheduleRevision,
        enabled, advanceMinutes, intervalMs, profileId, expectedProfileRevision, options, mutationId }, requestOptions);
}

export function exportWorldSimulation({ worldId, expectedWorldRevision, expectedScopeRevision, expectedGlobalRevision,
    componentRevisions, bookRevisions, name, mutationId = generateUuid(), ...options } = {}) {
    return request('simulation/export', { worldId, expectedWorldRevision, expectedScopeRevision, expectedGlobalRevision,
        componentRevisions, bookRevisions, name, mutationId }, options);
}

export function launchSavedWorld({ worldId, expectedWorldRevision, name, ownerKey, chatId = generateUuid(),
    mutationId = generateUuid(), reuseFreshChat = false, expectedChatRevision, loadToken, ...options } = {}) {
    if (!worldId || !Number.isInteger(expectedWorldRevision) || expectedWorldRevision < 1) {
        return Promise.reject(Object.assign(new Error('The selected saved-world revision is no longer current.'), { code: 'REVISION_CONFLICT' }));
    }
    return request('launch', {
        worldId, expectedWorldRevision, name, ownerKey, chatId, mutationId, reuseFreshChat,
        ...(reuseFreshChat ? { expectedChatRevision, loadToken } : {}),
    }, options);
}

export function worldSelectionKey(selection) {
    return selection?.worldId ? `${selection.worldId}@${Number(selection.revision)}` : '';
}

/** A response belongs to the draft only while its selection and request generation are still current. */
export function isCurrentWorldPreview({ selection, requestId, currentSelection, currentRequestId }) {
    return Boolean(requestId && currentRequestId === requestId
        && worldSelectionKey(selection) && worldSelectionKey(selection) === worldSelectionKey(currentSelection));
}

export function savedWorldPreviewSummary(world) {
    const locations = Array.isArray(world?.locations) ? world.locations : [];
    const routes = Array.isArray(world?.geography?.routes) ? world.geography.routes : [];
    const journeys = Array.isArray(world?.simulation?.map?.mapEvolutionJourneys) ? world.simulation.map.mapEvolutionJourneys : [];
    return {
        title: String(world?.title || 'Saved world'),
        id: String(world?.id || ''),
        revision: Number(world?.revision || 0),
        locations: locations.length,
        routes: routes.length,
        journeys: journeys.length,
        clock: String(world?.simulation?.clock?.label || ''),
        labels: locations.map(location => String(location.label || '')).filter(Boolean).slice(0, 12),
    };
}

export async function readSavedWorldFile(file) {
    if (!file) throw new Error('Choose a world library JSON file.');
    if (file.size > 8_000_000) throw new Error('World library files are limited to 8 million characters.');
    let value;
    try { value = JSON.parse(await file.text()); } catch { throw new Error('This file does not contain valid JSON.'); }
    if (value?.format !== 'multihog-world-library') {
        throw Object.assign(new Error('Choose a full world-library file. Version 1 scenario packages require the separate compatibility path.'), { code: 'SCENARIO_V1_COMPATIBILITY_REQUIRED' });
    }
    return value;
}

export function requireWorldExportReceipt(result) {
    const world = result?.world;
    if (!world || world.format !== 'multihog-world-library' || world.version !== 1
        || typeof world.id !== 'string' || !world.id || !Number.isInteger(world.revision) || world.revision < 1) {
        throw new Error('The world export response could not be verified.');
    }
    return result;
}

export function downloadSavedWorldPackage(world, filename = '') {
    const value = world?.package || world?.world || world;
    if (!value || typeof value !== 'object') throw new Error('There is no saved world to download.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
    const title = String(value.title || 'world').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'world';
    link.download = filename || `${title}.multihog-world-library.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
