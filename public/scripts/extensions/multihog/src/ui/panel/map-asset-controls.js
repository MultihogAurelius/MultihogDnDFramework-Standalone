import { MAP_ASSET_KINDS, MAP_ASSET_KNOWLEDGE, MAP_ASSET_STATES, MAP_HOSTED_GATEWAY_ASSET_KINDS,
    resolveMapLocationTarget } from '../../../dungeon-reality.js';

const DRAG_HANDLE = '.rt-map-asset-drag';
const GRAPH_ROOM = '.rt-dungeon-graph-node-revealed[data-area-id]';
const GRAPH_ASSET = '[data-map-asset-id]';
const GRAPH_CONTROL = `${GRAPH_ASSET}, [data-map-room-title]`;
const ROOM_TARGET = `[data-map-asset-area], ${GRAPH_ROOM}`;
const DRAG_THRESHOLD = 5;
const SCROLL_EDGE = 24;
const SCROLL_STEP = 10;

function scrollTowardEdge(point, start, end) {
    if (point < start || point > end) return 0;
    if (point - start < SCROLL_EDGE) return -SCROLL_STEP;
    if (end - point < SCROLL_EDGE) return SCROLL_STEP;
    return 0;
}

function option(value, label = value) {
    return new Option(label, value);
}

function buildAssetFields(host, map, asset, location, readable) {
    const fields = {};
    const addField = (key, caption, input, value, wide = false) => {
        const label = document.createElement('label');
        if (wide) label.className = 'rt-map-asset-wide';
        label.textContent = caption;
        input.className = 'text_pole';
        input.value = value ?? '';
        label.append(input);
        host.append(label);
        fields[key] = input;
        return input;
    };
    const text = (key, label, maxLength) => {
        const input = document.createElement('input');
        input.maxLength = maxLength;
        return addField(key, label, input, asset?.[key]);
    };
    const select = (key, label, values, selected) => {
        const input = document.createElement('select');
        input.append(...values.map(value => option(value)));
        return addField(key, label, input, selected);
    };
    const gateway = MAP_HOSTED_GATEWAY_ASSET_KINDS.includes(asset?.kind);
    if (!gateway) {
        text('name', 'Name', 240).required = true;
        const kinds = MAP_ASSET_KINDS.filter(kind => !MAP_HOSTED_GATEWAY_ASSET_KINDS.includes(kind)
            && (kind !== 'BUILDING' || map.kind === 'SETTLEMENT' || asset?.kind === kind));
        const kind = select('kind', 'Kind', kinds, asset?.kind || 'CREATURE');
        select('state', 'Status', MAP_ASSET_STATES, asset?.state || 'ACTIVE');
        const destination = addField('location', 'Location', document.createElement('select'), '');
        const rooms = [...readable.querySelectorAll('[data-map-asset-area]')].map(card => map.areas.find(area => area.id === card.dataset.mapAssetArea));
        const visibleIds = new Set([...readable.querySelectorAll('[data-map-asset]')].map(card => card.dataset.mapAsset));
        const fillLocations = selected => {
            const choices = rooms.map(room => option(room.id, room.name));
            for (const container of map.assets) {
                if (container.id !== asset?.id && visibleIds.has(container.id) && container.location
                    && resolveMapLocationTarget(map, container.id, kind.value).container?.id === container.id) {
                    choices.push(option(container.id, `Inside ${container.name}`));
                }
            }
            if (asset && !choices.some(choice => choice.value === (location ?? ''))) {
                choices.unshift(option(location ?? '', location ? 'Current placement' : 'Unplaced'));
            }
            destination.replaceChildren(...choices);
            destination.value = selected ?? '';
            if (destination.selectedIndex < 0 && choices.length) destination.selectedIndex = 0;
        };
        fillLocations(location);
        kind.addEventListener('change', () => fillLocations(destination.value));
        destination.addEventListener('change', () => destination.setCustomValidity(''));
    }
    select('knowledge', 'Visibility', MAP_ASSET_KNOWLEDGE, asset?.knowledge || 'KNOWN');
    const description = document.createElement('textarea');
    description.rows = 3;
    description.maxLength = 12000;
    addField('detail', 'Description', description, asset?.detail, true);
    if (!gateway) {
        const champion = select('is_champion', 'Champion', ['No', 'Yes'], asset?.is_champion ? 'Yes' : 'No');
        const updateChampion = () => {
            champion.disabled = fields.kind.value !== 'CREATURE';
            if (champion.disabled) champion.value = 'No';
        };
        fields.kind.addEventListener('change', updateChampion);
        updateChampion();
        text('behavior', 'Behavior', 2000);
        text('faction', 'Faction', 240);
        text('owner', 'Owner', 240);
        text('duration', 'Duration', 240);
        const count = document.createElement('input');
        count.type = 'number';
        count.min = '1';
        count.max = '99';
        addField('count', 'Count', count, asset?.count);
    }
    return fields;
}

function changedFieldValues(fields, original) {
    return Object.fromEntries(Object.entries(fields)
        .filter(([key, input]) => input.value !== original[key])
        .map(([key, input]) => [key, input.value]));
}

function restoreDraftValues(fields, values) {
    for (const [key, value] of Object.entries(values)) {
        if (fields[key] && key !== 'location') fields[key].value = value;
    }
    if (Object.hasOwn(values, 'kind')) fields.kind?.dispatchEvent(new Event('change'));
    if (!fields.location || !Object.hasOwn(values, 'location')) return;
    if (![...fields.location.options].some(choice => choice.value === values.location)) {
        fields.location.add(option(values.location, 'Unavailable location'));
        fields.location.setCustomValidity('Choose an available location.');
    }
    fields.location.value = values.location;
}

/** Inline editing in the inspector. Only rendered cards and revealed graph nodes are interactive. */
export function bindMapAssetControls(root, { readable, hideAssetTip, getDocument, save, reload, paint, canToggle, canEdit, onStateChange }) {
    const toggle = root.querySelector('.rt-map-manage-assets');
    const tools = root.querySelector('.rt-map-asset-tools');
    const hint = tools.querySelector('.rt-map-asset-hint');
    const draftStatus = tools.querySelector('.rt-map-asset-drafts');
    const status = tools.querySelector('[role="status"]');
    const retry = tools.querySelector('.rt-map-asset-retry');
    const reloadButton = tools.querySelector('.rt-map-asset-reload');
    const graph = root.querySelector('[data-map-graph]');
    let active = false;
    let busy = false;
    let pending = null;
    let draft = null;
    const parkedDrafts = new Map();
    let draggedId = '';
    let dropTarget = null;
    let graphDrag = null;
    let scrollFrame = 0;
    let suppressGraphClick = false;
    const canSelect = () => active && !busy && !pending && canEdit();
    const canStart = () => canSelect() && !draft;

    function updateControls() {
        toggle.setAttribute('aria-pressed', String(active));
        toggle.disabled = busy || Boolean(pending || draft) || !canEdit();
        tools.hidden = !active;
        retry.hidden = !pending;
        reloadButton.hidden = !pending;
        retry.disabled = reloadButton.disabled = busy;
        hint.hidden = !readable.querySelector('[data-map-asset-area]');
        for (const button of readable.querySelectorAll('[data-map-asset-action]')) button.disabled = !canSelect();
        if (draft) draft.editor.disabled = busy || Boolean(pending);
        draftStatus.textContent = parkedDrafts.size === 1 ? '1 unsaved draft to resume.'
            : parkedDrafts.size > 1 ? `${parkedDrafts.size} unsaved drafts to resume.` : '';
        onStateChange();
    }

    function closeDraft() {
        draft?.editor.remove();
        draft = null;
    }

    function parkDraft() {
        if (!draft) return;
        const values = changedFieldValues(draft.fields, draft.original);
        if (Object.keys(values).length) parkedDrafts.set(draft.key, values);
        closeDraft();
    }

    function highlightDrop(target) {
        if (dropTarget === target) return;
        dropTarget?.classList.remove('rt-map-asset-drop-target');
        dropTarget = target;
        dropTarget?.classList.add('rt-map-asset-drop-target');
    }

    function clearGraphDrag() {
        cancelAnimationFrame(scrollFrame);
        scrollFrame = 0;
        graphDrag?.preview?.remove();
        graphDrag?.marker.classList.remove('rt-map-asset-drag-source');
        graphDrag = null;
        highlightDrop(null);
    }

    function clearDrag() {
        draggedId = '';
        clearGraphDrag();
    }

    function moveAsset(assetId, location) {
        if (getDocument().assets.find(asset => asset.id === assetId)?.location === location) return;
        void commit({ action: 'update', assetId, fields: { location } });
    }

    async function commit(change) {
        pending = change;
        busy = true;
        status.textContent = 'Saving asset changes…';
        updateControls();
        try {
            await save(change);
            closeDraft();
            pending = null;
            status.textContent = 'Asset changes saved.';
        } catch (error) {
            if (error.code === 'MAP_ASSET_EDIT_INVALID') pending = null;
            status.textContent = error.code === 'REVISION_CONFLICT'
                ? 'The map changed. Reload the map before editing again.'
                : error.message || 'Asset changes could not be saved.';
            status.scrollIntoView({ block: 'nearest' });
        } finally {
            busy = false;
            updateControls();
        }
    }

    function openDraft(anchor, assetId, roomId, trigger) {
        hideAssetTip();
        const key = assetId ? `asset:${assetId}` : `room:${roomId}`;
        if (draft?.key === key) {
            draft.focus();
            return;
        }
        parkDraft();
        status.textContent = '';
        const map = getDocument();
        const asset = assetId ? map.assets.find(item => item.id === assetId) : null;
        const editor = document.createElement('fieldset');
        editor.className = 'rt-map-asset-editor';
        editor.innerHTML = `
            <legend></legend>
            <div class="rt-map-asset-fields"></div>
            <div class="rt-map-asset-actions">
                <button type="button" class="menu_button" data-save>Save Asset</button>
                <button type="button" class="menu_button" data-cancel>Cancel</button>
            </div>`;
        const room = map.areas.find(area => area.id === roomId);
        editor.querySelector('legend').textContent = asset ? `Edit Asset · ${asset.name}` : `Add Asset · ${room?.name || 'Room'}`;
        const fields = buildAssetFields(editor.querySelector('.rt-map-asset-fields'), map, asset, asset ? asset.location : roomId, readable);
        const original = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value]));
        if (parkedDrafts.has(key)) {
            restoreDraftValues(fields, parkedDrafts.get(key));
            parkedDrafts.delete(key);
        }
        editor.querySelector('[data-save]').addEventListener('click', () => {
            if (!Object.values(fields).every(input => input.reportValidity())) return;
            const changes = {};
            for (const [key, input] of Object.entries(fields)) {
                if (asset && input.value === original[key]) continue;
                if (key === 'is_champion' && input.disabled && !asset?.is_champion) continue;
                changes[key] = key === 'is_champion' ? input.value === 'Yes'
                    : key === 'count' ? (input.value ? input.valueAsNumber : null)
                        : key === 'location' ? (input.value || null) : input.value.trim();
            }
            if (asset && !Object.keys(changes).length) {
                closeDraft();
                updateControls();
                trigger.focus();
                return;
            }
            void commit(asset ? { action: 'update', assetId, fields: changes } : { action: 'add', fields: changes });
        });
        editor.querySelector('[data-cancel]').addEventListener('click', () => {
            closeDraft();
            updateControls();
            trigger.focus();
        });
        if (asset && !MAP_HOSTED_GATEWAY_ASSET_KINDS.includes(asset.kind)) {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'menu_button';
            remove.textContent = 'Remove Asset';
            remove.addEventListener('click', () => {
                if (remove.dataset.confirmed) {
                    void commit({ action: 'remove', assetId });
                } else {
                    const warning = document.createElement('p');
                    warning.textContent = 'Remove this asset? Any contents will stay in their room.';
                    editor.querySelector('.rt-map-asset-actions').before(warning);
                    remove.textContent = 'Confirm Removal';
                    remove.dataset.confirmed = '1';
                }
            });
            editor.querySelector('.rt-map-asset-actions').append(remove);
        }
        anchor.after(editor);
        const focus = () => (fields.name || fields.detail).focus();
        draft = { editor, key, fields, original, focus };
        updateControls();
        focus();
    }

    toggle.addEventListener('click', () => {
        if (!active && !canToggle()) return;
        active = !active;
        status.textContent = '';
        paint();
    });
    retry.addEventListener('click', () => { if (pending && !busy) void commit(pending); });
    reloadButton.addEventListener('click', async () => {
        busy = true;
        updateControls();
        try {
            await reload();
            pending = null;
            status.textContent = 'Map reloaded.';
        } catch (error) {
            status.textContent = error.message || 'The map could not be reloaded.';
        } finally {
            busy = false;
            updateControls();
        }
    });
    readable.addEventListener('click', event => {
        const button = event.target.closest('[data-map-asset-action]');
        if (!button || !canSelect()) return;
        const assetCard = button.closest('[data-map-asset]');
        const areaCard = button.closest('[data-map-asset-area]');
        openDraft((assetCard || areaCard).firstElementChild, assetCard?.dataset.mapAsset, areaCard?.dataset.mapAssetArea, button);
    });

    const activateGraphControl = event => {
        const control = event.target.closest(GRAPH_CONTROL);
        if (!control || !canSelect() || graph.dataset.didPan === '1') return;
        event.preventDefault();
        if (event.type === 'click' && suppressGraphClick) {
            suppressGraphClick = false;
            return;
        }
        openDraft(graph, control.dataset.mapAssetId, control.closest(GRAPH_ROOM).dataset.areaId, control);
    };
    graph.addEventListener('click', activateGraphControl);
    graph.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') activateGraphControl(event);
    });
    const roomAtPointer = event => {
        const room = document.elementFromPoint(event.clientX, event.clientY)?.closest(GRAPH_ROOM);
        return room && graph.contains(room) ? room : null;
    };
    const scrollGraphDuringDrag = () => {
        scrollFrame = 0;
        if (!graphDrag?.point) return;
        const { clientX, clientY } = graphDrag.point;
        const { left, right, top, bottom } = graph.getBoundingClientRect();
        if (clientX < left || clientX > right || clientY < top || clientY > bottom) return;
        const priorLeft = graph.scrollLeft;
        const priorTop = graph.scrollTop;
        graph.scrollLeft += scrollTowardEdge(clientX, left, right);
        graph.scrollTop += scrollTowardEdge(clientY, top, bottom);
        if (graph.scrollLeft === priorLeft && graph.scrollTop === priorTop) return;
        highlightDrop(roomAtPointer(graphDrag.point));
        scrollFrame = requestAnimationFrame(scrollGraphDuringDrag);
    };
    graph.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0 || !canSelect()) return;
        suppressGraphClick = false;
        if (draft) return;
        const marker = event.target.closest(GRAPH_ASSET);
        if (!marker || MAP_HOSTED_GATEWAY_ASSET_KINDS.includes(marker.dataset.assetKind)) return;
        marker.setPointerCapture(event.pointerId);
        graphDrag = { marker, pointerId: event.pointerId, x: event.clientX, y: event.clientY, preview: null };
    });
    graph.addEventListener('pointermove', event => {
        if (graphDrag?.pointerId !== event.pointerId) return;
        if (!graphDrag.preview) {
            if (Math.hypot(event.clientX - graphDrag.x, event.clientY - graphDrag.y) < DRAG_THRESHOLD) return;
            hideAssetTip();
            const preview = document.createElement('span');
            preview.className = 'rt-map-asset-drag-preview';
            preview.textContent = graphDrag.marker.dataset.assetName;
            root.append(preview);
            graphDrag.preview = preview;
            graphDrag.marker.classList.add('rt-map-asset-drag-source');
        }
        graphDrag.preview.style.left = `${event.clientX + 12}px`;
        graphDrag.preview.style.top = `${event.clientY + 12}px`;
        graphDrag.point = { clientX: event.clientX, clientY: event.clientY };
        highlightDrop(roomAtPointer(event));
        if (!scrollFrame) scrollFrame = requestAnimationFrame(scrollGraphDuringDrag);
    });
    graph.addEventListener('pointerup', event => {
        if (graphDrag?.pointerId !== event.pointerId) return;
        const { marker, preview } = graphDrag;
        const room = preview ? roomAtPointer(event) : null;
        suppressGraphClick = Boolean(preview);
        clearGraphDrag();
        if (room && room !== marker.closest(GRAPH_ROOM) && canStart()) {
            moveAsset(marker.dataset.mapAssetId, room.dataset.areaId);
        }
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
        graph.addEventListener(type, event => {
            if (graphDrag?.pointerId === event.pointerId) clearGraphDrag();
        });
    }
    readable.addEventListener('dragstart', event => {
        const handle = event.target.closest(DRAG_HANDLE);
        if (!handle || !canStart() || !event.dataTransfer) {
            event.preventDefault();
            return;
        }
        draggedId = handle.closest('[data-map-asset]').dataset.mapAsset;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', 'Map asset');
    });
    root.addEventListener('dragover', event => {
        if (!draggedId || !canStart()) return;
        const target = event.target.closest(ROOM_TARGET);
        highlightDrop(target);
        if (!target) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
    });
    root.addEventListener('dragleave', event => {
        if (!dropTarget || dropTarget.contains(event.relatedTarget)) return;
        highlightDrop(null);
    });
    root.addEventListener('dragend', clearDrag);
    root.addEventListener('drop', event => {
        const target = event.target.closest(ROOM_TARGET);
        if (!draggedId || !target || !canStart()) return;
        event.preventDefault();
        const assetId = draggedId;
        const location = target.dataset.mapAssetArea || target.dataset.areaId;
        clearDrag();
        moveAsset(assetId, location);
    });
    return {
        get active() { return active; },
        get busy() { return busy; },
        get hasDraft() { return Boolean(draft); },
        get hasPending() { return Boolean(pending); },
        beforePaint() { closeDraft(); clearDrag(); },
        updateControls,
    };
}
