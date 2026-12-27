import { MAX_ROOM_COORDINATE, MAP_AREA_KNOWLEDGE, MAP_CONNECTION_STATES } from '../../../dungeon-reality.js';
import { createMapStudio, exportMapTemplate } from '../../../map-studio.js';

const button = (action, icon, label) => `<button type="button" data-action="${action}"><i class="fa-solid fa-${icon}" aria-hidden="true"></i>${label}</button>`;
const choices = (values, current) => values.map(value => `<option${value === current ? ' selected' : ''}>${value}</option>`).join('');

export function openMapStudio(host, { document, siteId, assertCurrent, location, escape, preview, save, exit, graphHost }) {
    const draft = createMapStudio(document, location);
    let busy = false, pending = null, proposal = null;
    host.innerHTML = `
        <div class="rt-studio-bar">
            ${button('undo', 'rotate-left', 'Undo')}${button('redo', 'rotate-right', 'Redo')}
            ${button('reset', 'diagram-project', 'Reset Layout')}
            ${button('save', 'floppy-disk', 'Save Map')}${button('exit', 'xmark', 'Exit')}
            <span role="status"></span>
        </div>
        <p class="rt-studio-hint">Drag rooms to arrange them. Focus a room and use arrow keys to move it. Drag empty space to pan.</p>
        <div class="rt-studio-fields"></div>
        <details data-assist><summary>Expand, audit or import a wing</summary>
            <label>Include nearby rooms (the selected room is always included)<select multiple data-wing></select></label>
            <label>Request<textarea data-request rows="2" placeholder="Add a five-room infirmary"></textarea></label>
            <div class="rt-studio-bar">${button('expansion', 'wand-magic-sparkles', 'Propose Rooms')}${button('audit', 'magnifying-glass', 'Audit Site')}
                ${button('export', 'download', 'Export Template')}${button('import', 'upload', 'Import Template')}</div>
            <label>Template or review<textarea data-review rows="7"></textarea></label>
            <div data-decision hidden><ul data-additions></ul>
                <div class="rt-studio-bar">${button('accept', 'check', 'Add to Draft')}${button('reject', 'xmark', 'Reject')}</div>
            </div>
        </details>`;
    const wing = host.querySelector('[data-wing]');
    const review = host.querySelector('[data-review]');
    const fields = host.querySelector('.rt-studio-fields');
    const status = host.querySelector('[role=status]');
    const control = action => host.querySelector(`[data-action="${action}"]`);
    function sync(message = '') {
        fields.inert = busy || !!pending || !!proposal;
        wing.inert = fields.inert;
        host.querySelector('[data-decision]').hidden = !proposal;
        review.readOnly = !!proposal;
        for (const button of host.querySelectorAll('[data-assist] button')) {
            button.disabled = busy || !!pending || (!!proposal && !button.closest('[data-decision]'));
        }
        control('undo').disabled = fields.inert || !draft.canUndo;
        control('redo').disabled = fields.inert || !draft.canRedo;
        control('reset').disabled = fields.inert || !draft.map.roomPositions;
        if (control('road')) control('road').disabled = fields.inert || draft.dirty;
        control('save').disabled = busy || !!proposal || !draft.dirty;
        control('exit').disabled = busy;
        control('exit').lastChild.textContent = pending ? 'Reload' : draft.dirty ? 'Discard' : 'Exit';
        control('save').lastChild.textContent = pending ? 'Retry Save' : 'Save Map';
        status.textContent = message || (draft.dirty ? 'Unsaved changes to this campaign.' : 'Select a room on the graph or below.');
    }
    function render() {
        const { room, map } = draft;
        const option = row => `<option value="${escape(row.id)}"${row === room ? ' selected' : ''}>${escape(row.name || row.id)}</option>`;
        const targets = map.areas.filter(row => row !== room && !room.connections.some(edge => edge.to === row.id));
        wing.innerHTML = map.areas.filter(row => row !== room).map(option).join('');
        fields.innerHTML = `
            <section>
                <div class="rt-studio-bar"><label>Room<select data-room>${map.areas.map(option).join('')}</select></label>
                    ${room === map.areas[0] ? '' : button('remove', 'trash', 'Remove')}</div>
                <div class="rt-studio-bar rt-studio-entrance">
                    <strong>⚑ Entrance · <span data-entrance>${escape(map.areas[0].name)}</span></strong>
                    ${room === map.areas[0] ? '' : button('entrance', 'flag', 'Set Entrance')}
                </div>
                <p class="rt-studio-hint">Visitors arrive here unless their route specifies a room.${room === map.areas[0] ? ' Set another entrance before removing this room.' : ''}</p>
                <div class="rt-studio-bar">
                    <label>Name<input data-field="name" value="${escape(room.name)}" ${room.id === draft.occupied ? 'readonly title="The party is here"' : ''}></label>
                    <label>Knowledge<select data-field="knowledge">${choices(MAP_AREA_KNOWLEDGE, room.knowledge)}</select></label>
                </div>
                <label>Geometry and description · one fact per line<textarea rows="4" data-field="geometry">${escape(room.geometry.join('\n'))}</textarea></label>
                <label>New room linked to this one<input data-new placeholder="Room name"></label>
                <div class="rt-studio-bar">${button('add', 'plus', 'Add Room')}${button('duplicate', 'copy', 'Copy Geometry')}</div>
            </section>
            <section>
                <strong>Routes</strong> · edits apply in both directions
                <div class="rt-studio-bar">${button('road', 'road', 'Link Sites')} Save room edits first.</div>
                ${room.connections.map(edge => `
                    <div class="rt-studio-bar" data-target="${escape(edge.to)}">
                        <label>${escape(map.areas.find(row => row.id === edge.to).name)}
                            <select data-field="state">${choices(MAP_CONNECTION_STATES, edge.state)}</select></label>
                        <label>Traversal details<input data-field="detail" value="${escape(edge.detail)}"></label>
                        ${button('unlink', 'link-slash', 'Unlink')}
                    </div>`).join('')}
                ${targets.length ? `<div class="rt-studio-bar"><label>Destination<select data-to>${targets.map(option).join('')}</select></label>
                    ${button('link', 'link', 'Connect')}</div>` : ''}
            </section>`;
        sync();
        preview(draft);
    }
    host.oninput = ({ target }) => {
        const key = target.dataset.field;
        if (!key || pending || busy || proposal) return;
        const route = target.closest('[data-target]');
        if (route) draft.passage(route.dataset.target, {
            state: route.querySelector('select').value, detail: route.querySelector('input').value,
        }, target);
        else draft.edit({ [key]: key === 'geometry' ? target.value.split('\n') : target.value }, target);
        if (key === 'name') fields.querySelector('[data-room]').selectedOptions[0].textContent = target.value;
        if (key === 'name' && draft.room === draft.map.areas[0]) fields.querySelector('[data-entrance]').textContent = target.value;
        sync();
        if (key !== 'geometry' && key !== 'detail') preview(draft);
    };
    function select(id) {
        if (busy || pending || proposal) return;
        draft.select(id);
        render();
    }
    host.onchange = ({ target }) => {
        if (target.matches('[data-room]')) select(target.value);
        if (!proposal && target.dataset.field === 'detail') preview(draft);
    };
    host.onclick = async event => {
        const clicked = event.target.closest('button');
        if (!clicked || busy) return;
        const action = clicked.dataset.action;
        try {
            if (action === 'exit' || action === 'save') {
                if (action === 'save') pending ||= draft.validate();
                busy = true;
                sync(action === 'save' ? 'Saving…' : 'Closing…');
                if (action === 'save') await save(pending);
                else await exit(!!pending);
                return;
            }
            if (pending) return;
            if (action === 'road') {
                busy = true;
                sync('Loading world routes…');
                const { linkSites } = await import('../../../../../multihog/studio-road.js');
                assertCurrent();
                const linked = await linkSites(siteId, draft.room, assertCurrent);
                busy = false;
                return sync(linked ? 'World route saved.' : '');
            }
            if (action === 'export') {
                review.value = JSON.stringify(exportMapTemplate(draft.validate()), null, 2);
                review.select();
                return sync('Copy the selected template to reuse it. It includes hidden rooms and assets.');
            }
            if (['expansion', 'audit', 'import'].includes(action)) {
                const selection = [draft.room.id, ...Array.from(wing.selectedOptions, row => row.value)];
                if (action === 'import') proposal = draft.previewTemplate(JSON.parse(review.value));
                else {
                    busy = true;
                    sync('Waiting for Map Studio…');
                    const { askStudio } = await import('../../../../../multihog/studio-assistant.js');
                    assertCurrent();
                    const answer = await askStudio(action, { siteId, map: draft.validate(), selection }, host.querySelector('[data-request]').value);
                    assertCurrent();
                    busy = false;
                    review.value = answer;
                    if (action === 'audit') return sync('Audit only. No edits made.');
                    proposal = draft.previewExpansion(JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/gi, '')), selection);
                }
                const addedRooms = proposal.areas.slice(draft.map.areas.length);
                review.value = JSON.stringify({ addedRooms,
                    addedAssets: proposal.assets.slice(draft.map.assets.length),
                    changedLinks: proposal.areas.slice(0, draft.map.areas.length).flatMap((row, i) =>
                        row.connections.slice(draft.map.areas[i].connections.length).map(edge => ({ from: row.id, ...edge }))),
                    removed: [] }, null, 2);
                const rooms = new Map(proposal.areas.map(room => [room.id, room.name]));
                const additions = addedRooms.map(room => {
                    const item = document.createElement('li');
                    item.textContent = [room.name, room.connections.map(edge => rooms.get(edge.to) + ' (' + edge.state.toLowerCase() + ')').join(', ')].join(' · ');
                    return item;
                });
                host.querySelector('[data-additions]').replaceChildren(...additions);
                preview({ map: proposal, room: draft.room, addedRooms: new Set(addedRooms.map(room => room.id)) });
                return sync('Review the highlighted rooms and their links before adding them to the draft.');
            }
            if (action === 'accept' || action === 'reject') {
                if (action === 'accept') draft.accept(proposal);
                proposal = null;
                review.value = '';
            }
            if (action === 'reset') draft.resetLayout();
            if (action === 'undo') draft.undo();
            if (action === 'redo') draft.redo();
            if (action === 'remove') draft.remove();
            if (action === 'entrance') draft.setEntrance();
            if (action === 'add' || action === 'duplicate') draft.add(fields.querySelector('[data-new]').value, action === 'duplicate');
            if (action === 'unlink') draft.passage(clicked.closest('[data-target]').dataset.target, null);
            if (action === 'link') draft.passage(fields.querySelector('[data-to]').value, { state: 'OPEN', detail: '' });
            render();
            if (action === 'entrance') fields.querySelector('[data-room]').focus();
        } catch (error) {
            busy = false;
            sync(error.message);
        }
    };
    render();
    const dispose = bindRoomMovement(graphHost, {
        enabled: () => !busy && !pending && !proposal,
        preview: (id, point) => preview(draft, { id, point }),
        cancel: () => preview(draft),
        commit(id, point) {
            if (point) draft.move(id, point);
            select(id);
        },
    });
    return { select, dispose, canClose: () => !busy && (!draft.dirty || globalThis.confirm('Close without saving this map draft?')) };
}

function bindRoomMovement(host, { enabled, preview, cancel, commit }) {
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    const clamp = value => Math.max(0, Math.min(MAX_ROOM_COORDINATE, Math.round(value)));
    const room = event => event.target.closest('[data-area-id][aria-pressed]');
    const origin = node => {
        const rect = node.querySelector('rect');
        return { x: rect.x.baseVal.value, y: rect.y.baseVal.value };
    };
    const local = event => new DOMPoint(event.clientX, event.clientY)
        .matrixTransform(host.querySelector('svg').getScreenCTM().inverse());
    const focus = id => {
        const node = [...host.querySelectorAll('[data-area-id]')].find(item => item.dataset.areaId === id);
        node?.focus({ preventScroll: true });
        node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    let drag;
    host.addEventListener('pointerdown', event => {
        const node = room(event);
        if (!node || event.button !== 0 || event.target.closest('[data-map-asset-id]')) return;
        event.stopImmediatePropagation();
        if (drag || !enabled() || !event.isPrimary) return;
        // The SVG is replaced on every preview. Capture on its persistent scroll container.
        host.setPointerCapture(event.pointerId);
        drag = { id: node.dataset.areaId, pointer: event.pointerId, start: local(event), origin: origin(node),
            clientX: event.clientX, clientY: event.clientY };
        node.focus({ preventScroll: true });
    }, options);
    host.addEventListener('pointermove', event => {
        if (drag?.pointer !== event.pointerId) return;
        if (!drag.point && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) <= 5) return;
        const now = local(event);
        drag.point = { x: clamp(drag.origin.x + now.x - drag.start.x), y: clamp(drag.origin.y + now.y - drag.start.y) };
        preview(drag.id, drag.point);
    }, options);
    function finish(event) {
        if (!drag || (event.pointerId != null && drag.pointer !== event.pointerId)) return;
        const { id, pointer, point, origin } = drag;
        drag = null;
        if (host.hasPointerCapture(pointer)) host.releasePointerCapture(pointer);
        if (event.type !== 'pointerup' || !enabled()) {
            if (point) cancel();
            return;
        }
        commit(id, point && (point.x !== origin.x || point.y !== origin.y) ? point : null);
        focus(id);
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) host.addEventListener(type, finish, options);
    window.addEventListener('blur', finish, { signal: controller.signal });
    window.addEventListener('keydown', event => {
        if (!drag || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        finish(event);
    }, options);
    const directions = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    host.addEventListener('keydown', event => {
        const node = room(event);
        if (!node || drag || !enabled() || event.target.closest('[data-map-asset-id]')) return;
        const direction = directions[event.key];
        if (!direction && !['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const id = node.dataset.areaId;
        const { x, y } = origin(node);
        const step = event.shiftKey ? 1 : 10;
        commit(id, direction && { x: clamp(x + step * direction[0]), y: clamp(y + step * direction[1]) });
        focus(id);
    }, options);
    return () => controller.abort();
}
