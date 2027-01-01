import crypto from 'node:crypto';
import { forumState, readForumPosts, forumContribution, FORUM_RETAINED_POSTS } from './evolution-forum.js';
import { buildForumRoundSystemPrompt, buildForumRoundUserMessage } from '../../public/scripts/multihog/forum-round-prompt.js';

const MAX_OWN_POSTS = 5;
const MAX_REPLIES = 5;
const MAX_WIDER = 6;
const MAX_CONTEXT_CHARS = 3000;

const publicPostColumns = `sequence, site_id AS siteId, speaker, minutes, time_label AS timeLabel,
    text, thread, thread_site_id AS threadSiteId, parent, cycle_id AS cycleId, round, committed_at AS committedAt`;

/**
 * Prepare a discussion cycle: pin the cycle ID, committed world time,
 * revision, eligible sites and knowledge policy. Called once per tick
 * before any discussion rounds begin.
 */
export function prepareDiscussionCycle(database, { worldId, worldMinutes, worldTimeLabel, worldRevision, knowledgeBoundary, siteIds }) {
    const board = forumState(database, worldId);
    if (!board?.enabled) return null;
    const cycleId = crypto.randomUUID();
    const now = Date.now();
    database.prepare(`INSERT INTO multihog_evolution_forum_rounds
        (world_id, cycle_id, round, status, cutoff, world_minutes, world_time_label, world_revision, knowledge_boundary, round_count, created_at)
        VALUES (?, ?, 1, 'open', ?, ?, ?, ?, ?, 1, ?)`)
        .run(worldId, cycleId, board.sequence, worldMinutes, worldTimeLabel, worldRevision, Number(knowledgeBoundary), now);
    return { cycleId, round: 1, cutoff: board.sequence, worldMinutes, worldTimeLabel, worldRevision, knowledgeBoundary, siteIds };
}

/**
 * Read the current round state for a cycle.
 */
export function readRound(database, worldId, cycleId, round) {
    return database.prepare(`SELECT * FROM multihog_evolution_forum_rounds
        WHERE world_id = ? AND cycle_id = ? AND round = ?`).get(worldId, cycleId, round);
}

/**
 * Build the conversational context for one GM's dedicated forum call.
 * Includes their own recent posts, direct replies, and wider discussion.
 * All sites see the same board cutoff (pinned at cycle start).
 */
export function buildDiscussionContext(database, { worldId, cycleId, cutoff, siteId, siteName, siteBriefing }) {
    const allPosts = database.prepare(`SELECT ${publicPostColumns} FROM multihog_evolution_forum_posts
        WHERE world_id = ? AND sequence <= ? ORDER BY sequence DESC`).all(worldId, cutoff);

    // Own recent contributions (including proposals that went nowhere)
    const ownPosts = allPosts
        .filter(p => p.siteId === siteId)
        .slice(0, MAX_OWN_POSTS)
        .reverse()
        .map(p => ({ ref: `p${p.sequence}`, time: p.timeLabel, text: p.text, sequence: p.sequence }));

    // Direct replies to this GM's threads
    const ownSequences = new Set(allPosts.filter(p => p.siteId === siteId).map(p => p.sequence));
    const ownThreads = new Set(allPosts.filter(p => p.siteId === siteId).map(p => p.thread));
    const replies = allPosts
        .filter(p => p.siteId !== siteId && (ownThreads.has(p.thread) || (p.parent && ownSequences.has(p.parent))))
        .slice(0, MAX_REPLIES)
        .reverse()
        .map(p => ({ ref: `p${p.sequence}`, site: p.speaker, time: p.timeLabel, text: p.text, sequence: p.sequence }));

    // Wider discussion among other GMs (excluding own posts and direct replies)
    const replySequences = new Set(replies.map(r => r.sequence));
    const widerDiscussion = allPosts
        .filter(p => p.siteId !== siteId && !replySequences.has(p.sequence))
        .slice(0, MAX_WIDER)
        .reverse()
        .map(p => ({ ref: `p${p.sequence}`, site: p.speaker, time: p.timeLabel, text: p.text, sequence: p.sequence }));

    // Build the reply-targetable inbox: replies + wider discussion, with refs
    const inboxMap = new Map();
    for (const p of [...replies, ...widerDiscussion]) {
        inboxMap.set(p.ref, { ref: p.ref, site: p.site, time: p.time, text: p.text });
    }
    // Enforce context budget
    let totalChars = JSON.stringify([...inboxMap.values()]).length;
    const inbox = [...inboxMap.values()];
    while (totalChars > MAX_CONTEXT_CHARS && inbox.length > 0) {
        const removed = inbox.pop();
        totalChars -= JSON.stringify(removed).length + 1;
    }

    return {
        siteBriefing,
        ownPosts: ownPosts.map(({ ref, time, text }) => ({ ref, time, text })),
        replies: replies.map(({ ref, site, time, text }) => ({ ref, site, time, text })),
        widerDiscussion: widerDiscussion.map(({ ref, site, time, text }) => ({ ref, site, time, text })),
        inbox,
        refs: new Map(inbox.map(p => [p.ref, allPosts.find(ap => `p${ap.sequence}` === p.ref)])),
    };
}

/**
 * Record a per-site receipt for a discussion round.
 * Persisted immediately so a crash can resume only missing work.
 */
export function recordRoundReceipt(database, { worldId, cycleId, round, siteId, outcome, postSequence = null, error = null }) {
    const now = Date.now();
    database.prepare(`INSERT INTO multihog_evolution_forum_receipts
        (world_id, cycle_id, round, site_id, outcome, post_sequence, error, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(world_id, cycle_id, round, site_id) DO UPDATE SET
            outcome = excluded.outcome, post_sequence = excluded.post_sequence,
            error = excluded.error, created_at = excluded.created_at`)
        .run(worldId, cycleId, round, siteId, outcome, postSequence, error, now);
}

/**
 * Read existing receipts for a round (for crash recovery).
 */
export function readRoundReceipts(database, worldId, cycleId, round) {
    return database.prepare(`SELECT * FROM multihog_evolution_forum_receipts
        WHERE world_id = ? AND cycle_id = ? AND round = ?`).all(worldId, cycleId, round);
}

/**
 * Publish accepted posts from a discussion round in an independent,
 * lease-checked transaction. One failed speaker does not discard others.
 * Returns the new board sequence.
 */
export function publishDiscussionRound(database, { worldId, cycleId, round, contributions, sourceJob, now }) {
    const roundRow = readRound(database, worldId, cycleId, round);
    if (!roundRow || roundRow.status !== 'open') return null;

    const board = forumState(database, worldId);
    if (!board?.enabled) return null;

    const roundInfo = database.prepare(`SELECT world_minutes, world_time_label FROM multihog_evolution_forum_rounds
        WHERE world_id = ? AND cycle_id = ? AND round = ?`).get(worldId, cycleId, round);

    const insert = database.prepare(`INSERT INTO multihog_evolution_forum_posts
        (world_id, sequence, site_id, speaker, minutes, time_label, text, thread, thread_site_id, parent, source_job, cycle_id, round, committed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    let sequence = board.sequence;
    const published = [];

    // Stable order: by site_id for deterministic publication
    const sorted = [...contributions].sort((a, b) => a.siteId.localeCompare(b.siteId));
    for (const contribution of sorted) {
        if (contribution.outcome !== 'posted') continue;
        sequence++;
        const thread = contribution.parent ? contribution.thread : sequence;
        const threadSiteId = contribution.parent ? contribution.threadSiteId : contribution.siteId;
        insert.run(worldId, sequence, contribution.siteId, contribution.speaker,
            roundInfo.world_minutes, roundInfo.world_time_label, contribution.text,
            thread, threadSiteId, contribution.parent ?? null, sourceJob, cycleId, round, now);
        published.push({ siteId: contribution.siteId, sequence, text: contribution.text });
        recordRoundReceipt(database, { worldId, cycleId, round, siteId: contribution.siteId,
            outcome: 'posted', postSequence: sequence });
    }

    // Record non-posted outcomes
    for (const contribution of sorted) {
        if (contribution.outcome === 'posted') continue;
        recordRoundReceipt(database, { worldId, cycleId, round, siteId: contribution.siteId,
            outcome: contribution.outcome, error: contribution.error ?? null });
    }

    database.prepare('UPDATE multihog_evolution_forums SET sequence = ? WHERE world_id = ?').run(sequence, worldId);
    database.prepare('DELETE FROM multihog_evolution_forum_posts WHERE world_id = ? AND sequence <= ?')
        .run(worldId, sequence - FORUM_RETAINED_POSTS);

    return { sequence, published };
}

/**
 * Close a discussion round. A closed round never reopens.
 */
export function closeDiscussionRound(database, { worldId, cycleId, round }) {
    database.prepare(`UPDATE multihog_evolution_forum_rounds SET status = 'closed', closed_at = ?
        WHERE world_id = ? AND cycle_id = ? AND round = ? AND status = 'open'`)
        .run(Date.now(), worldId, cycleId, round);
}

/**
 * Start a new round within an existing cycle (for multi-round discussions).
 * The new round's cutoff is the current board sequence, so it can read
 * the previous round's published posts.
 */
export function startNextRound(database, { worldId, cycleId, round }) {
    const board = forumState(database, worldId);
    if (!board?.enabled) return null;
    const prev = readRound(database, worldId, cycleId, round - 1);
    if (!prev || prev.status !== 'closed') return null;
    const now = Date.now();
    database.prepare(`INSERT INTO multihog_evolution_forum_rounds
        (world_id, cycle_id, round, status, cutoff, world_minutes, world_time_label, world_revision, knowledge_boundary, round_count, created_at)
        VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`)
        .run(worldId, cycleId, round, board.sequence, prev.world_minutes, prev.world_time_label,
            prev.world_revision, prev.knowledge_boundary, round, now);
    return { cycleId, round, cutoff: board.sequence };
}

/**
 * Read all published posts up to a cutoff for the map evolution handoff.
 * Includes cycle and round identity for context.
 */
export function readDiscussionForEvolution(database, worldId, cutoff) {
    return database.prepare(`SELECT ${publicPostColumns} FROM multihog_evolution_forum_posts
        WHERE world_id = ? AND sequence <= ? ORDER BY sequence`).all(worldId, cutoff);
}

/**
 * Run one dedicated discussion round. Each eligible site gets its own
 * inference call with a neutral prompt and conversational context.
 * Accepted posts are published in an independent transaction.
 *
 * Returns { cycleId, round, cutoff, published, receipts } or null if
 * the forum is disabled or not in dedicated mode.
 */
export async function runDiscussionRound({
    database, worldId, worldMinutes, worldTimeLabel, worldRevision,
    sites, provider, profile, knowledgeBoundary = true, signal, notify, personas = null,
}) {
    const board = forumState(database, worldId);
    if (!board?.enabled || !board.dedicated) return null;

    // Prepare the cycle (pins cutoff, time, revision)
    const siteIds = sites.map(s => s.entryId);
    const cycle = prepareDiscussionCycle(database, {
        worldId, worldMinutes, worldTimeLabel, worldRevision, knowledgeBoundary, siteIds,
    });
    if (!cycle) return null;

    const { cycleId, round, cutoff } = cycle;
    const contributions = [];
    const receipts = [];

    // Each site gets its own dedicated inference call.
    // All sites see the same board cutoff (pinned at cycle start).
    for (const site of sites) {
        if (signal?.aborted) break;
        const siteId = site.entryId;
        const siteName = site.siteRoot;

        try {
            // Build conversational context: own posts, replies, wider discussion
            const context = buildDiscussionContext(database, {
                worldId, cycleId, cutoff, siteId, siteName,
                siteBriefing: site.briefing || `${siteName}: ${site.premise || 'No additional context.'}`,
            });

            const persona = personas?.[siteId] || personas?.[siteName] || null;
            const systemPrompt = buildForumRoundSystemPrompt({ siteName, knowledgeBoundary, persona });
            const userMessage = buildForumRoundUserMessage({
                siteBriefing: context.siteBriefing,
                ownPosts: context.ownPosts,
                replies: context.replies,
                widerDiscussion: context.widerDiscussion,
                inbox: context.inbox,
            });

            // Dedicated inference call — forum only, no map operations
            let rawOutput = '';
            const request = {
                purpose: 'forum-round',
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userMessage },
                ],
                signal,
                privateOutput: true,
            };
            for await (const event of provider.dispatch({ ...request, profile })) {
                if (event.type === 'delta') rawOutput += event.text;
            }

            // Parse and validate the contribution
            let parsed;
            try {
                parsed = JSON.parse(rawOutput);
            } catch {
                recordRoundReceipt(database, { worldId, cycleId, round, siteId, outcome: 'failed', error: 'Invalid JSON' });
                receipts.push({ siteId, outcome: 'failed', error: 'Invalid JSON' });
                continue;
            }

            const contribution = forumContribution(parsed?.forum, { refs: context.refs });
            if (contribution.outcome === 'posted') {
                contributions.push({
                    siteId, speaker: siteName, outcome: 'posted',
                    text: contribution.text, parent: contribution.parent,
                    thread: contribution.thread, threadSiteId: contribution.threadSiteId,
                });
                receipts.push({ siteId, outcome: 'posted' });
            } else {
                recordRoundReceipt(database, { worldId, cycleId, round, siteId,
                    outcome: contribution.outcome, error: contribution.error ?? null });
                receipts.push({ siteId, outcome: contribution.outcome });
            }
        } catch (error) {
            const outcome = signal?.aborted ? 'failed' : 'timeout';
            recordRoundReceipt(database, { worldId, cycleId, round, siteId, outcome,
                error: String(error?.message || error).slice(0, 200) });
            receipts.push({ siteId, outcome, error: String(error?.message || error).slice(0, 200) });
        }
    }

    // Publish accepted posts in an independent transaction.
    // One failed speaker does not discard other speakers' work.
    const now = Date.now();
    const publishResult = publishDiscussionRound(database, {
        worldId, cycleId, round, contributions, sourceJob: cycleId, now,
    });

    closeDiscussionRound(database, { worldId, cycleId, round });

    // Notify observers after commit (SSE reconnect via sequence replay)
    if (publishResult?.published?.length && notify) notify(worldId);

    return {
        cycleId, round,
        cutoff: publishResult?.sequence ?? cutoff,
        published: publishResult?.published ?? [],
        receipts,
    };
}
