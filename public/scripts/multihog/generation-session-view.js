const labels = Object.freeze({ retry: 'Retry failed jobs', 'continue-stale': 'Continue with stale state',
    reconnect: 'Reconnect', stop: 'Stop this turn' });
const rendered = new WeakMap();
const deferred = new WeakMap();

function shouldDeferMapBanner(container, status) {
    if (status?.kind !== 'working' || status?.theme !== 'map-architect') return false;
    const doc = container?.ownerDocument;
    const classes = doc?.documentElement?.classList;
    return Boolean(doc?.getElementById?.('chat')?.classList?.contains?.('rt-story'))
        && Boolean(classes?.contains?.('rt-smooth-streaming') || classes?.contains?.('rt-combat-waiting'));
}

function detachDeferredListener(container) {
    const state = deferred.get(container);
    if (!state) return;
    state.doc?.removeEventListener?.('rt_smooth_streaming_sync', state.listener);
    state.doc?.removeEventListener?.('rt_combat_reveal_sync', state.listener);
    deferred.delete(container);
}

function attachDeferredListener(container, status, onAction) {
    const existing = deferred.get(container);
    if (existing) {
        existing.status = status;
        existing.onAction = onAction;
        return;
    }
    const doc = container?.ownerDocument;
    const state = {
        doc,
        status,
        onAction,
        listener() {
            renderGenerationStatus(container, state.status, state.onAction);
        },
    };
    doc?.addEventListener?.('rt_smooth_streaming_sync', state.listener);
    doc?.addEventListener?.('rt_combat_reveal_sync', state.listener);
    deferred.set(container, state);
}

/** Only text nodes enter this region; provider errors are not trusted markup. */
export function renderGenerationStatus(container, status, onAction) {
    if (!container) return;
    let effective = status;
    if (shouldDeferMapBanner(container, status)) {
        attachDeferredListener(container, status, onAction);
        effective = { kind: 'idle', actions: [] };
    } else {
        detachDeferredListener(container);
    }
    const previous = rendered.get(container);
    const layout = JSON.stringify([effective.kind, effective.theme, effective.icon, effective.failures, effective.actions]);
    const updateControls = state => {
        if (state.text && state.text.textContent !== effective.text) state.text.textContent = effective.text;
        state.onAction = onAction;
        for (const [action, button] of state.buttons) {
            const label = (action === 'stop' && effective.stopLabel) || (action === 'retry' && effective.retryLabel) || labels[action];
            if (button.textContent !== label) button.textContent = label;
            if (button.disabled !== Boolean(effective.disabled)) button.disabled = Boolean(effective.disabled);
        }
    };
    if (previous?.layout === layout) {
        updateControls(previous);
        return;
    }
    const state = { layout, onAction, buttons: new Map() };
    rendered.set(container, state);
    if (container.hidden !== (effective.kind === 'idle')) container.hidden = effective.kind === 'idle';
    if (container.dataset.status !== effective.kind) container.dataset.status = effective.kind;
    if (container.dataset.theme !== (effective.theme || '')) container.dataset.theme = effective.theme || '';
    container.replaceChildren();
    if (container.hidden) return;
    const document = container.ownerDocument;
    if (effective.icon) {
        const icon = document.createElement('i');
        icon.className = `fa-solid ${effective.icon} fa-fw`;
        icon.setAttribute('aria-hidden', 'true');
        container.append(icon, document.createTextNode(' '));
    }
    const text = document.createElement('span');
    state.text = text;
    container.append(text);
    if (effective.failures?.length) {
        const list = document.createElement('ul');
        for (const failure of effective.failures) {
            const item = document.createElement('li');
            item.textContent = `${failure.kind}: ${String(failure.message).slice(0, 600)}`;
            list.append(item);
        }
        container.append(list);
    }
    const actions = document.createElement('div');
    actions.className = 'generation-session-actions';
    for (const action of effective.actions || []) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'menu_button';
        state.buttons.set(action, button);
        button.addEventListener('click', () => { void state.onAction(action); });
        actions.append(button);
        if (effective.theme === 'map-architect' && action === 'stop') {
            const hint = 'If this often takes too long, use a faster model, use a profile with a lower thinking effort, or set a thinking budget.\n\nTurning off maps just because you don\'t want to wait is highly NOT recommended — they add incredible depth to the simulation, especially with World Evolution, which makes things move and generate emergent stories.';
            const help = document.createElement('button');
            help.type = 'button';
            help.className = 'menu_button generation-session-help';
            help.textContent = '?';
            help.dataset.tooltip = hint;
            help.setAttribute('aria-label', hint);
            actions.append(help);
        }
    }
    container.append(actions);
    updateControls(state);
}
