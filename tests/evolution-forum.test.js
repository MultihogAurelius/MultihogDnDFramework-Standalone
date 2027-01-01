import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@jest/globals';
import { commitForumWindow, forumContribution, forumInbox, pinForum, readForumPosts, readPinnedForum } from '../src/multihog/evolution-forum.js';
import { ensureMultihogSchema } from '../src/multihog/schema.js';

function post(sequence, siteId, extra = {}) {
    return { sequence, siteId, speaker: siteId, timeLabel: 'Day 1, 08:00',
        minutes: sequence, thread: sequence, threadSiteId: siteId, text: `Post ${sequence}`, ...extra };
}

test('the inbox excludes same-window and future posts, reserves replies and rotates authors', () => {
    const inbox = forumInbox([
        post(1, 'home'),
        post(2, 'quiet peer'),
        post(3, 'busy peer'),
        post(4, 'busy peer'),
        post(5, 'busy peer'),
        post(6, 'busy peer', { thread: 1, threadSiteId: 'home', parent: 1 }),
        post(7, 'third peer', { thread: 1, threadSiteId: 'home', parent: 1 }),
        post(8, 'busy peer', { thread: 1, threadSiteId: 'home', parent: 1 }),
        post(9, 'peer at decision time'),
        post(10, 'peer at window end'),
    ], 'home', 10, 9);
    expect(inbox.excerpts.map(item => item.ref)).toEqual(['p8', 'p7', 'p6', 'p5', 'p2', 'p4']);
    expect(inbox.excerpts[0]).toMatchObject({ parent: 'p1', parentExcerpt: 'Post 1' });
    expect(inbox.omitted).toBe(1);
    expect(forumContribution([{ channel: 'room', reply_to: 'p1', text: 'Reply.' }], inbox)).toEqual({ outcome: 'undelivered_parent' });
    expect(forumContribution([{ channel: 'room', reply_to: 'p8', text: '  Reply to the reply. ' }], inbox))
        .toEqual({ outcome: 'posted', parent: 8, thread: 1, threadSiteId: 'home', text: 'Reply to the reply.' });
});

test('long quoted contributions share the inbox budget and missing parents stay expired', () => {
    const retained = Array.from({ length: 10 }, (_, index) => post(index + 11, `peer ${index}`, {
        parent: 1, thread: 1, threadSiteId: 'home', text: '🪶"'.repeat(200),
    }));
    const inbox = forumInbox(retained, 'home', 30, 30);
    expect(inbox.excerpts.length).toBeGreaterThan(1);
    expect(inbox.excerpts.length).toBeLessThanOrEqual(6);
    expect(JSON.stringify(inbox.excerpts).length).toBeLessThanOrEqual(1600);
    expect(inbox.excerpts.every(item => item.parent === 'expired')).toBe(true);
    expect(inbox.expiredParents).toBe(inbox.excerpts.length);
    expect(forumContribution([{ channel: 'room', text: '🪶'.repeat(401) }], inbox)).toEqual({ outcome: 'invalid_text' });
});

test('retention cannot make a committed old window eligible to publish again', () => {
    const database = new DatabaseSync(':memory:');
    try {
        ensureMultihogSchema(database);
        database.prepare('INSERT INTO multihog_world_simulations VALUES (?, ?, 1, ?, 1, ?, 0, 0)').run('world', 'library', 'World', 'ready');
        database.prepare('INSERT INTO multihog_evolution_forums (world_id, enabled) VALUES (?, 1)').run('world');
        const publish = minutes => {
            const jobId = `job-${minutes}`;
            database.exec('BEGIN IMMEDIATE');
            pinForum(database, 'world', jobId);
            commitForumWindow(database, { worldId: 'world', jobId, now: minutes, passes: [
                { siteId: 'peer', speaker: 'Peer', timeLabel: `minute ${minutes}`, minutes,
                    contribution: { outcome: 'posted', text: 'Post' }, delivered: [], omitted: 0, expiredParents: 0 },
            ] });
            database.exec('COMMIT');
        };
        for (let minutes = 1; minutes <= 257; minutes++) publish(minutes);
        publish(1);
        const posts = readForumPosts(database, 'world');
        expect(posts).toHaveLength(256);
        expect(posts[0].sequence).toBe(2);
        expect(posts.at(-1).sequence).toBe(257);
        expect(readPinnedForum(database, 'world', 'job-1')).toEqual(posts);
        expect(readPinnedForum(database, 'world', 'job-257')).toBeNull();
    } finally {
        database.close();
    }
});
