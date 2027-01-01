/** Mount the private board on explicit disclosure; keep its stream separate from tick status. */
export function mountWorldForum(section, setExpanded) {
    const filter = section.querySelector('[data-forum-thread]');
    const feed = section.querySelector('[data-forum-feed]');
    const status = section.querySelector('[data-forum-status]');
    const toggle = section.querySelector('[data-action="forum-toggle"]');
    const posts = new Map();
    let enabled = false, ready = false, busy = false, connected = false;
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
        status.textContent = !connected ? (ready ? 'Reconnecting…' : 'Connecting to the Writers’ Room…')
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
            enabled = update.enabled;
            schedulePaint();
        });
        stream.addEventListener('forum-unavailable', () => {
            if (source === stream) close();
        });
        stream.onerror = () => {
            if (source !== stream) return;
            if (stream.readyState === EventSource.CLOSED) { close(); return; }
            connected = false;
            schedulePaint();
        };
        schedulePaint();
    }

    filter.addEventListener('change', schedulePaint);
    return {
        open, close,
        get worldId() { return worldId; },
        get enabled() { return enabled; },
        updateBusy(value) {
            busy = value;
            if (source) toggle.disabled = busy || !connected || !ready;
        },
    };
}
