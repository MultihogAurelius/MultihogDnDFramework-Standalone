import { beforeEach, afterEach, expect, it, vi } from 'vitest';
vi.mock('../../../popup.js', () => ({ Popup: { show: { confirm: vi.fn() } } }));
const f = vi.hoisted(() => ({ chat: 'a', signal: { aborted: false }, scene: vi.fn(), records: vi.fn(), catalog: vi.fn(), groups: vi.fn(), readScene: vi.fn() }));
vi.mock('../../../multihog/npc-detail-dialog.js', () => ({ showNpcDetail: vi.fn() }));
vi.mock('../../../multihog/manifest-edit-drafts.js', () => ({ manifestDrafts: vi.fn() }));
vi.mock('../../../multihog/relationship-tier-view.js', () => ({ renderRelTierRow: vi.fn() }));
vi.mock('../../../multihog/player-card-dialog.js', () => ({ showPlayerCardDetail: vi.fn() }));
vi.mock('../../../multihog/campaign-card-library.js', () => ({ saveCampaignNpcToLibrary: vi.fn() }));
vi.mock('../../../multihog/image-file.js', () => ({ fileToDataUrl: vi.fn() }));
vi.mock('../../../chat-submission-service.js', () => ({ isLorebookTaskRunning: vi.fn() }));
vi.mock('../../../multihog/player-card-editor.js', () => ({ createPlayerCardEditor: () => null }));
vi.mock('../../../multihog/lorebook-actions.js', () => ({ captureLorebookTask: vi.fn() }));
vi.mock('../../../multihog/world-import-dialog.js', () => ({ showWorldImport: vi.fn() }));
vi.mock('../../../chat-state-client.js', () => ({ getChatIdentity: () => ({state:'loaded',chatId:f.chat}), getChatViewSignal: () => f.signal }));
vi.mock('../../../multihog/lore-catalog.js', () => ({ readCampaignLoreContext: () => ({ scopeId: f.chat }), readManifestPinTarget: () => null }));
vi.mock('../../../multihog/visual-state.js', () => ({ readVisualState: vi.fn() }));
vi.mock('../../../multihog/scene-state.js', () => ({ readSceneViewState: f.readScene }));
vi.mock('../../../multihog/campaign-records-view.js', () => ({ readCampaignRecordsView: f.records, readNpcRelationshipView: vi.fn(), readNpcRelationship: vi.fn(), readLocationMappingPreferences: vi.fn() }));
vi.mock('../../../multihog/campaign-lore-views.js', () => ({ readCampaignMaps: vi.fn(async () => ({ sites: [], currentLocation: '' })) }));
vi.mock('../../../multihog/location-display-settings.js', () => ({ showLocationDisplaySettings: vi.fn() }));
vi.mock('../../../multihog/npc-card-settings.js', () => ({ showNpcCardSettings: vi.fn() }));
vi.mock('../../../multihog/location-detail-dialog.js', () => ({ showLocationDetail: vi.fn() }));
vi.mock('../src/ui/panel/panel-scene-view.js', () => ({ refreshImmersionView: f.scene, hasActiveDungeonMap: vi.fn(), initializeSceneView: vi.fn() }));
vi.mock('../src/ui/panel/card-synopsis.js', () => ({ getCardAppearanceSynopsis: vi.fn() }));
vi.mock('../../../multihog/native-agent-configuration.js', () => ({ refreshNativeAgentConfiguration: vi.fn() }));
vi.mock('../dungeon-reality.js', () => ({ extractDungeonMapSection: vi.fn(), parseDungeonMapDocument: vi.fn(), stripDungeonMapSection: vi.fn() }));
vi.mock('../src/ui/panel/lorebook-display-groups.js', () => ({ groupLorebookManifest: f.groups }));
vi.mock('../src/state/sqlite-state-store.js', () => ({ readStateComponent: vi.fn() }));
vi.mock('../src/state/section-enabled.js', () => ({ isLocationMappingEnabled: () => false, isWorldMapsEnabled: () => false }));
vi.mock('../src/ui/panel/dungeon-map-panel.js', () => ({ openDungeonMapReadablePopup: vi.fn() }));
vi.mock('../../../multihog/tracker-view.js', () => ({ refreshRenderedView: vi.fn() }));
vi.mock('../../../multihog/agent-view-refresh.js', () => ({ refreshAgentManifestNow: vi.fn(), refreshLorebookAgentViewsNow: vi.fn() }));
vi.mock('../../../multihog/visual-settings-dialogs.js', () => ({ showPortraitSettingsMenu: vi.fn(), showLocationImageSettingsMenu: vi.fn() }));
vi.mock('../state-manager.js', () => ({ getNpcRelationshipMax: vi.fn(), clampRelationshipValue: vi.fn(), relationshipBarPct: vi.fn() }));
vi.mock('../memo-processor.js', () => ({ escapeHtml: vi.fn(), sanitizeLorebookRecordContent: vi.fn() }));
vi.mock('../renderer.js', () => ({ escapeHtmlWithColor: vi.fn() }));
vi.mock('../router.js', () => ({ getLorebookManifest: f.catalog, deleteDungeonMapFromLocationEntry: vi.fn() }));
vi.mock('../map-evolution.js', () => ({ listMappedEvolutionSites: vi.fn() }));
vi.mock('../portraits.js', () => ({ scaleImageToLandscape: vi.fn(), applyPortraitData: vi.fn(), applyLocationImageData: vi.fn(), resolveLocationImageWithMeta: vi.fn(), buildLocationPath: vi.fn(), resolvePortraitSrcForPlayerCharacter: vi.fn() }));
vi.mock('../portrait-storage.js', () => ({ lookupCustomPortraitSrc: vi.fn() }));
vi.mock('../ui-editors.js', () => ({ openNpcSectionEditor: vi.fn(), openPcSectionEditor: vi.fn() }));
vi.mock('../../../multihog/active-lore-view.js', () => ({ renderActiveLoreView: vi.fn() }));
vi.mock('../src/ui/panel/manifest-pin-control.js', () => ({ createManifestPinAction: vi.fn() }));
vi.mock('../src/ui/panel/manifest-entry-actions.js', () => ({ createManifestEntryActions: vi.fn() }));
vi.mock('../../../../script.js', () => ({ substituteParams: value => value }));
import { mountCampaignRecordsView, refreshCampaignRecordsView } from '../src/ui/panel/campaign-records-controller.js';
import { showWorldImport } from '../../../multihog/world-import-dialog.js';

function node() {
    const listeners = new Map();
    return {
        style: {},
        children: [],
        innerHTML: 'original',
        contains: () => false,
        replaceChildren: vi.fn(function (fragment) { this.children = fragment.children; }),
        appendChild(child) { this.children.push(child); },
        querySelector() { return null; },
        setAttribute() {},
        addEventListener(type, fn) { listeners.set(type, fn); },
        listeners,
    };
}
const findDescendant = (root, predicate) => {
    for (const child of root.children || []) {
        if (predicate(child)) return child;
        const nested = findDescendant(child, predicate);
        if (nested) return nested;
    }
    return null;
};
function panel() { const list=node();return { list, isConnected:true, style:{display:''}, querySelector: vi.fn(() => list) }; }
let current;
beforeEach(() => { vi.clearAllMocks();f.chat='a';f.signal={aborted:false};f.scene.mockResolvedValue();f.readScene.mockReturnValue({locationImages:false});f.records.mockReturnValue({});f.catalog.mockResolvedValue([]);f.groups.mockReturnValue([]);vi.stubGlobal('document',{ getElementById: () => current, createElement: node, createDocumentFragment: node });current=null; });
afterEach(() => vi.unstubAllGlobals());

it('owns one renderer per mounted panel and never reads before a connected view is mounted', async () => {
    await refreshCampaignRecordsView();expect(f.readScene).not.toHaveBeenCalled();
    current=panel();const view=mountCampaignRecordsView({agentPanel:current});expect(mountCampaignRecordsView({agentPanel:current})).toBe(view);
    current.isConnected=false;await view.refresh('manual-button');expect(f.readScene).not.toHaveBeenCalled();
});

it('refreshes only the current mounted owner and preserves manual refresh semantics', async () => {
    current=panel();mountCampaignRecordsView({agentPanel:current});await refreshCampaignRecordsView('manual-button');
    expect(f.catalog).toHaveBeenCalledWith();expect(f.records).toHaveBeenCalledTimes(1);
    current=panel();await refreshCampaignRecordsView();expect(f.catalog).toHaveBeenCalledTimes(1);
    mountCampaignRecordsView({agentPanel:current});await refreshCampaignRecordsView();expect(f.catalog).toHaveBeenLastCalledWith();
});

it('loads empty Campaign Records on first open while the scene refresh is pending', async () => {
    const scene = Promise.withResolvers();
    f.scene.mockReturnValue(scene.promise);
    current = panel();
    const view = mountCampaignRecordsView({ agentPanel: current });
    const initialRefresh = view.refresh();

    try {
        await initialRefresh;
        expect(f.scene).toHaveBeenCalledOnce();
        expect(f.groups).toHaveBeenCalledWith([], expect.objectContaining({ ensureNpcs: true }));
        const importButton = findDescendant(current.list, child => child.textContent === 'Expand World');
        importButton.onclick();
        expect(showWorldImport).toHaveBeenCalledOnce();
    } finally {
        scene.resolve();
        await initialRefresh;
    }
});

it('discards Campaign Records results from a chat that is no longer open', async () => {
    const oldCatalog = Promise.withResolvers();
    f.catalog.mockReturnValueOnce(oldCatalog.promise);
    current = panel();
    const view = mountCampaignRecordsView({ agentPanel: current });
    const oldRefresh = view.refresh();
    f.signal.aborted = true;
    f.signal = { aborted: false };
    f.chat = 'b';
    const currentRefresh = view.refresh();
    oldCatalog.resolve([{ id: 'NPC:1' }]);

    await Promise.all([oldRefresh, currentRefresh]);

    expect(f.catalog).toHaveBeenCalledTimes(2);
    expect(f.groups).toHaveBeenCalledOnce();
    expect(f.groups).toHaveBeenCalledWith([], expect.objectContaining({ ensureNpcs: true }));
});

it('rejects catalog results after the original panel disconnects', async () => {
    const started = Promise.withResolvers();
    const catalog = Promise.withResolvers();
    f.catalog.mockImplementation(() => {
        started.resolve();
        return catalog.promise;
    });
    current = panel();
    const original = current;
    const view = mountCampaignRecordsView({ agentPanel: original });
    const pending = view.refresh('manual-button');
    await Promise.race([
        started.promise,
        pending.then(() => { throw new Error('Expected refresh to invoke getLorebookManifest'); }),
    ]);
    original.isConnected = false;
    current = panel();
    catalog.resolve([]);
    await pending;
    expect(f.groups).not.toHaveBeenCalled();
    expect(current.list.innerHTML).toBe('original');
});

it('still refreshes immersion view on auto refresh when hidden or when auto-applying location backgrounds in Records mode', async () => {
    current = panel();
    current.style.display = 'none';
    const view = mountCampaignRecordsView({ agentPanel: current });
    await view.refresh('auto');
    expect(f.scene).toHaveBeenCalledOnce();
    expect(f.catalog).not.toHaveBeenCalled();

    f.scene.mockClear();
    current.style.display = '';
    f.readScene.mockReturnValue({
        locationImages: true,
        agentImmersionMode: false,
        portraitAutoApplyLocationBackground: true,
    });
    await view.refresh('auto');
    expect(f.scene).toHaveBeenCalledOnce();
});

it('retains the mounted records while new data is pending and skips identical replacement', async () => {
    current = panel();
    const view = mountCampaignRecordsView({ agentPanel: current });
    await view.refresh();
    const original = current.list.children[0];
    const pending = Promise.withResolvers();
    f.catalog.mockReturnValueOnce(pending.promise);
    const refresh = view.refresh();
    expect(current.list.children[0]).toBe(original);
    pending.resolve([]);
    await refresh;
    expect(current.list.children[0]).toBe(original);
    expect(current.list.replaceChildren).toHaveBeenCalledOnce();
    await view.refresh('artwork');
    expect(f.catalog).toHaveBeenCalledTimes(2);
    expect(current.list.replaceChildren).toHaveBeenCalledOnce();
});

it('toggles Show Hidden Locations immediately while focus is inside the records list', async () => {
    current = panel();
    const view = mountCampaignRecordsView({ agentPanel: current });
    await view.refresh('manual-button');
    expect(current.list.replaceChildren).toHaveBeenCalledTimes(1);

    const showHiddenBtn = findDescendant(current.list, child => String(child.className || '').includes('rt-loc-show-hidden-btn'));
    expect(showHiddenBtn).toBeTruthy();

    // Simulate the clicked button holding focus inside the records host.
    current.list.contains = () => true;
    globalThis.document.activeElement = showHiddenBtn;

    showHiddenBtn.listeners.get('click')({ stopPropagation() {} });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(current.list.replaceChildren).toHaveBeenCalledTimes(2);
    const updatedBtn = findDescendant(current.list, child => String(child.className || '').includes('rt-loc-show-hidden-btn'));
    expect(updatedBtn.className).toContain('is-active');
    expect(current.list.listeners.has('focusout')).toBe(false);
});
