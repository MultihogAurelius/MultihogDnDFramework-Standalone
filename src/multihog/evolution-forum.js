export const FORUM_RETAINED_POSTS = 256;
const MAX_EXCERPTS = 6;
const MAX_INBOX_CHARS = 1600;

const publicPostColumns = `sequence, site_id AS siteId, speaker, minutes, time_label AS timeLabel,
    text, thread, thread_site_id AS threadSiteId, parent, cycle_id AS cycleId, round, committed_at AS committedAt`;

export function forumState(database, worldId) {
    return database.prepare('SELECT * FROM multihog_evolution_forums WHERE world_id = ?').get(worldId);
}

export function readForumPosts(database, worldId, after = 0) {
    return database.prepare(`SELECT ${publicPostColumns} FROM multihog_evolution_forum_posts
        WHERE world_id = ? AND sequence > ? ORDER BY sequence`).all(worldId, after);
}

export function pinForum(database, worldId, jobId) {
    database.prepare(`UPDATE multihog_evolution_forums SET pinned_job = ?, cutoff = sequence
        WHERE world_id = ? AND enabled = 1 AND pinned_job IS NOT ?`).run(jobId, worldId, jobId);
}

export function readPinnedForum(database, worldId, jobId) {
    const board = forumState(database, worldId);
    if (!board?.enabled || board.pinned_job !== jobId) return null;
    return readForumPosts(database, worldId).filter(post => post.sequence <= board.cutoff);
}

function diversify(posts) {
    const authors = new Set();
    const first = [], rest = [];
    for (const post of posts) {
        (authors.has(post.siteId) ? rest : first).push(post);
        authors.add(post.siteId);
    }
    return [...first, ...rest];
}

export function forumInbox(posts, siteId, windowMinutes, decisionMinutes) {
    // Future timestamps are excluded even when the previous job committed first.
    const eligible = posts.filter(post => post.minutes < windowMinutes && post.minutes < decisionMinutes);
    const bySequence = new Map(eligible.map(post => [post.sequence, post]));
    const recent = eligible.filter(post => post.siteId !== siteId).reverse();
    const replies = diversify(recent.filter(post => post.threadSiteId === siteId));
    const others = diversify(recent.filter(post => post.threadSiteId !== siteId));
    const order = [...replies.slice(0, 3), ...others.slice(0, 3), ...replies.slice(3), ...others.slice(3)];
    const excerpts = [];
    const refs = new Map();
    let remaining = MAX_INBOX_CHARS - 2;
    for (const post of order) {
        if (excerpts.length === MAX_EXCERPTS) break;
        const parent = bySequence.get(post.parent);
        const ref = `p${post.sequence}`;
        const excerpt = { ref, site: post.speaker, time: post.timeLabel, text: post.text,
            ...(post.parent ? { parent: parent ? `p${post.parent}` : 'expired',
                ...(parent ? { parentExcerpt: parent.text.slice(0, 90) } : {}) } : {}) };
        let length = JSON.stringify(excerpt).length;
        if (length + Number(excerpts.length > 0) > remaining) {
            delete excerpt.parentExcerpt;
            if (parent) excerpt.parentContext = 'omitted';
            excerpt.text = excerpt.text.slice(0, 100);
            excerpt.excerpt = true;
            length = JSON.stringify(excerpt).length;
        }
        const cost = length + Number(excerpts.length > 0);
        if (cost > remaining) continue;
        remaining -= cost;
        excerpts.push(excerpt);
        refs.set(ref, post);
    }
    return { excerpts, refs, omitted: recent.length - excerpts.length,
        expiredParents: excerpts.filter(excerpt => excerpt.parent === 'expired').length };
}

export function forumContribution(raw, inbox) {
    if (raw === undefined || (Array.isArray(raw) && !raw.length)) return { outcome: 'silent' };
    if (!Array.isArray(raw) || raw.length !== 1) return { outcome: 'invalid_count' };
    const post = raw[0];
    if (!post || post.channel !== 'room' || typeof post.text !== 'string'
        || Object.keys(post).some(key => !['channel', 'text', 'reply_to'].includes(key))) return { outcome: 'invalid_post' };
    const text = post.text.trim();
    if (!text || [...text].length > 400) return { outcome: 'invalid_text' };
    const parent = Object.hasOwn(post, 'reply_to') ? inbox.refs.get(post.reply_to) : null;
    if (Object.hasOwn(post, 'reply_to') && !parent) return { outcome: 'undelivered_parent' };
    return { outcome: 'posted', text, parent: parent?.sequence ?? null,
        thread: parent?.thread ?? null, threadSiteId: parent?.threadSiteId ?? null };
}

/** Call only within the lease-checked transaction accepting the site outcomes. */
export function commitForumWindow(database, { worldId, jobId, now, passes }) {
    const board = forumState(database, worldId);
    if (!board?.enabled || board.pinned_job !== jobId || !passes.length) return;
    const minutes = passes[0].minutes;
    // Logical time is strictly increasing across independent ticks. A retained
    // watermark prevents an old window from republishing after its posts prune.
    if (board.last_window !== null && minutes <= board.last_window) return;
    const insert = database.prepare(`INSERT INTO multihog_evolution_forum_posts
        (world_id, sequence, site_id, speaker, minutes, time_label, text, thread, thread_site_id, parent, source_job, cycle_id, round, committed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`);
    let sequence = board.sequence;
    const outcomes = [];
    const seen = new Set();
    for (const pass of passes) {
        if (pass.minutes !== minutes || seen.has(pass.siteId)) continue;
        seen.add(pass.siteId);
        const { outcome, text, parent, thread, threadSiteId } = pass.contribution;
        if (outcome === 'posted') {
            sequence++;
            // Integrated path: use jobId as cycle identity for per-window uniqueness.
            insert.run(worldId, sequence, pass.siteId, pass.speaker, minutes, pass.timeLabel,
                text, thread ?? sequence, threadSiteId ?? pass.siteId, parent ?? null, jobId, jobId, now);
        }
        outcomes.push({ siteId: pass.siteId, outcome, delivered: pass.delivered, omitted: pass.omitted,
            expiredParents: pass.expiredParents, repliedTo: parent ?? null });
    }
    database.prepare(`UPDATE multihog_evolution_forums SET sequence = ?, last_window = ?, last_delivery_json = ?
        WHERE world_id = ?`).run(sequence, minutes, JSON.stringify(outcomes), worldId);
    database.prepare('DELETE FROM multihog_evolution_forum_posts WHERE world_id = ? AND sequence <= ?')
        .run(worldId, sequence - FORUM_RETAINED_POSTS);
}
