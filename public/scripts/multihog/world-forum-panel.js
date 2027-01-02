/** Mount the private board on explicit disclosure; keep its stream separate from tick status. */
export function mountWorldForum(section, setExpanded, { onSettingsChange } = {}) {
    const filter = section.querySelector('[data-forum-thread]');
    const feed = section.querySelector('[data-forum-feed]');
    const status = section.querySelector('[data-forum-status]');
    const toggle = section.querySelector('[data-action="forum-toggle"]');
    const settings = section.querySelector('[data-forum-settings]');
    const dedicatedBox = section.querySelector('[data-forum-dedicated]');
    const openPolicyBox = section.querySelector('[data-forum-open-policy]');
    const posts = new Map();
    let enabled = false, ready = false, busy = false, connected = false;
    let dedicated = false, knowledgeBoundary = true, errorMessage = '';
    let source = null, worldId = '', frame = 0;

    function paint() {
        frame = 0;
        const ordered = [...posts.values()].sort((a, b) => a.sequence - b.sequence);
        const selection = filter.value;
        const threads = new Set(ordered.map(post => post.thread));
        filter.replaceChildren(new Option('All threads', ''));
        for (const thread of threads) {
            const root = posts.get(thread);
            const excerpt = root?.text.replace(/\s+/g, ' ').slice(0, 52);
            filter.add(new Option(root ? `${root.speaker} · ${excerpt}` : `Thread ${thread} · opening expired`, String(thread)));
        }
        filter.value = threads.has(Number(selection)) ? selection : '';
        filter.disabled = !threads.size;
        toggle.disabled = busy || !connected || !ready;
        toggle.textContent = enabled ? 'Disable Writers’ Room' : 'Enable Writers’ Room';
        if (settings) {
            settings.hidden = !enabled;
            if (dedicatedBox) { dedicatedBox.checked = dedicated; dedicatedBox.disabled = busy || !connected || !ready; }
            if (openPolicyBox) { openPolicyBox.checked = !knowledgeBoundary; openPolicyBox.disabled = busy || !connected || !ready; }
        }
        status.textContent = errorMessage ? errorMessage
            : !connected ? (ready ? 'Reconnecting…' : 'Connecting to the Writers’ Room…')
                : !enabled ? 'Writers’ Room is disabled for this world.'
                    : posts.size ? '' : 'No posts yet. Advance the world to give its site GMs a turn.';
        feed.replaceChildren();
        for (const post of ordered) {
            if (filter.value && post.thread !== Number(filter.value)) continue;
            const row = document.createElement('li');
            const heading = document.createElement('strong');
            const detail = document.createElement('small');
            const body = document.createElement('p');
            heading.textContent = `${post.speaker} · ${post.timeLabel}`;
            const parent = posts.get(post.parent);
            detail.textContent = `Thread ${post.thread}${post.parent ? (parent ? ` · Reply to ${parent.speaker}` : ' · Parent expired') : ''}`;
            body.textContent = post.text;
            row.append(heading, detail, body);
            feed.append(row);
        }
    }

    function schedulePaint() {
        if (!frame) frame = requestAnimationFrame(paint);
    }

    function close() {
        source?.close();
        source = null;
        worldId = '';
        ready = connected = enabled = false;
        errorMessage = '';
        posts.clear();
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        feed.replaceChildren();
        filter.replaceChildren();
        section.hidden = true;
        setExpanded(false);
    }

    function open(id) {
        close();
        worldId = id;
        section.hidden = false;
        setExpanded(true);
        const stream = new EventSource(`/api/multihog/worlds/simulation/forum/stream?worldId=${encodeURIComponent(id)}`);
        source = stream;
        stream.addEventListener('forum', event => {
            if (source !== stream) return;
            const update = JSON.parse(event.data);
            if (update.reset) posts.clear();
            for (const sequence of posts.keys()) if (sequence <= update.floor) posts.delete(sequence);
            for (const post of update.posts) posts.set(post.sequence, post);
            ready = connected = true;
            errorMessage = '';
            enabled = update.enabled;
            dedicated = Boolean(update.dedicated);
            knowledgeBoundary = update.knowledgeBoundary !== false;
            schedulePaint();
        });
        stream.addEventListener('forum-unavailable', () => {
            if (source !== stream) return;
            stream.close();
            source = null;
            ready = connected = false;
            errorMessage = 'Writers’ Room stream is unavailable. Try reopening it, or restart the server if it was recently updated.';
            schedulePaint();
        });
        stream.onerror = () => {
            if (source !== stream) return;
            if (stream.readyState === EventSource.CLOSED) {
                stream.close();
                source = null;
                connected = false;
                errorMessage = 'Could not connect to the Writers’ Room stream. Try reopening it, or restart the server if it was recently updated.';
                schedulePaint();
                return;
            }
            connected = false;
            schedulePaint();
        };
        schedulePaint();
    }

    filter.addEventListener('change', schedulePaint);

    function emitSettingsChange() {
        if (!enabled || !worldId) return;
        onSettingsChange?.({
            worldId,
            dedicated: Boolean(dedicatedBox?.checked),
            knowledgeBoundary: !openPolicyBox?.checked,
        });
    }

    dedicatedBox?.addEventListener('change', emitSettingsChange);
    openPolicyBox?.addEventListener('change', emitSettingsChange);

    return {
        open, close,
        get worldId() { return worldId; },
        get enabled() { return enabled; },
        get dedicated() { return dedicated; },
        get knowledgeBoundary() { return knowledgeBoundary; },
        updateBusy(value) {
            busy = value;
            if (source) {
                toggle.disabled = busy || !connected || !ready;
                if (dedicatedBox) dedicatedBox.disabled = busy || !connected || !ready;
                if (openPolicyBox) openPolicyBox.disabled = busy || !connected || !ready;
            }
        },
    };
}
