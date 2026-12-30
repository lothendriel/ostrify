import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import {
  clearNotificationStore,
  emptyNotificationStore,
  mergeNotifications,
  parseLatestRooms,
  parseModerationEntries,
  parseNostrArtistReleases,
  parseNotificationStore,
  parseOwnFollows,
  parseZapReceipts,
  planModerationNotifications,
  planReleaseNotifications,
  planRoomNotifications,
  planZapNotifications,
  releaseItemPath,
  type AppNotification,
  type FollowNotification,
  type ModerationEntry,
} from '@/lib/notifications';

const alice = 'a'.repeat(64);
const bob = 'b'.repeat(64);
const carol = 'c'.repeat(64);
const self = 'f'.repeat(64);
const now = 1_800_000_000;

function event(partial: Partial<NostrEvent> & { pubkey: string }): NostrEvent {
  return {
    id: 'id-' + Math.random().toString(16).slice(2),
    kind: 30000,
    created_at: 1_700_000_000,
    tags: [],
    content: '',
    sig: '0'.repeat(128),
    ...partial,
  } as NostrEvent;
}

describe('parseOwnFollows', () => {
  const wavlake = '12345678-1234-1234-1234-123456789abc';
  it('reads pubkeys, Tuniverse feeds and Wavlake artists from the newest set of each kind', () => {
    const events = [
      event({ pubkey: self, kind: 30000, created_at: 100, tags: [['d', 'ostrify-artists'], ['p', alice], ['i', 'https://podcastindex.org/podcast/42']] }),
      event({ pubkey: self, kind: 30000, created_at: 200, tags: [['d', 'ostrify-artists'], ['p', bob], ['i', 'https://podcastindex.org/podcast/77'], ['i', `https://wavlake.com/artist/${wavlake.toUpperCase()}`], ['i', 'https://wavlake.com/artist/123'], ['i', 'https://example.com/artist/456']] }),
      event({ pubkey: self, kind: 30000, created_at: 150, tags: [['d', 'ostrify-people'], ['p', carol], ['p', self], ['p', 'not-hex'], ['i', 'https://podcastindex.org/podcast/99']] }),
      // Older set for the same d is ignored.
      event({ pubkey: self, kind: 30000, created_at: 50, tags: [['d', 'ostrify-people'], ['p', alice]] }),
      // Another app's follow set is ignored.
      event({ pubkey: self, kind: 30000, created_at: 300, tags: [['d', 'other'], ['p', alice]] }),
      // Someone else's set is ignored.
      event({ pubkey: alice, kind: 30000, created_at: 400, tags: [['d', 'ostrify-artists'], ['p', carol]] }),
    ];
    expect(parseOwnFollows(events, self)).toEqual({
      pubkeys: [bob, carol],
      artistPubkeys: [bob],
      tuniverseFeedIds: ['77', '99'],
      wavlakeArtistIds: [wavlake],
    });
  });

  it('returns empty lists when nothing is followed', () => {
    expect(parseOwnFollows([], self)).toEqual({ pubkeys: [], artistPubkeys: [], tuniverseFeedIds: [], wavlakeArtistIds: [] });
  });

  it('prefers the lower id when two follow sets share a timestamp', () => {
    const events = [
      event({ pubkey: self, kind: 30000, created_at: 200, id: 'b'.repeat(64), tags: [['d', 'ostrify-artists'], ['p', alice]] }),
      event({ pubkey: self, kind: 30000, created_at: 200, id: 'a'.repeat(64), tags: [['d', 'ostrify-artists'], ['p', bob]] }),
    ];
    expect(parseOwnFollows(events, self).artistPubkeys).toEqual([bob]);
  });
});

describe('parseLatestRooms', () => {
  const room = (overrides: Partial<{ host: string; d: string; status: string; t: string; created_at: number; id: string; kind: number }> = {}) => event({
    kind: overrides.kind ?? 30311,
    pubkey: overrides.host ?? alice,
    created_at: overrides.created_at ?? 100,
    id: overrides.id ?? `room-${overrides.created_at ?? 100}`,
    tags: [
      ['d', overrides.d ?? 'room1'],
      ['t', overrides.t ?? 'ostrify-listening-room-v1'],
      ['status', overrides.status ?? 'live'],
    ],
  });

  it('keeps the newest record per room and reports live vs ended', () => {
    const rooms = parseLatestRooms([
      room({ created_at: 100, status: 'ended' }),
      room({ created_at: 200, status: 'live' }),
      room({ host: bob, d: 'room2', created_at: 150, status: 'ended' }),
    ], { followed: [alice, bob], self });
    expect(rooms).toEqual([
      { host: alice, roomId: 'room1', createdAt: 200, live: true },
      { host: bob, roomId: 'room2', createdAt: 150, live: false },
    ]);
  });

  it('ignores rooms from unfollowed hosts, other tags, other kinds and missing ids', () => {
    const rooms = parseLatestRooms([
      room({ host: carol }),
      room({ t: 'other-app' }),
      room({ kind: 30023 }),
      room({ host: self }),
      event({ kind: 30311, pubkey: alice, tags: [['t', 'ostrify-listening-room-v1'], ['status', 'live']] }),
    ], { followed: [alice, bob], self });
    expect(rooms).toEqual([]);
  });
});

describe('planRoomNotifications', () => {
  it('seeds the first run without notifying', () => {
    const plan = planRoomNotifications([{ host: alice, roomId: 'r1', createdAt: 100, live: true }], { roomLiveSeen: {}, roomsInitialized: false });
    expect(plan.notifications).toEqual([]);
    expect(plan.roomLiveSeen).toEqual({ [`${alice}:r1`]: 100 });
    expect(plan.roomsInitialized).toBe(true);
  });

  it('notifies once when a room starts live and stays quiet while the live record is updated', () => {
    const first = planRoomNotifications([{ host: alice, roomId: 'r1', createdAt: 200, live: true }], { roomLiveSeen: {}, roomsInitialized: true });
    expect(first.notifications).toEqual([
      { type: 'room-live', id: `room-live:${alice}:r1:200`, host: alice, roomId: 'r1', createdAt: 200, read: false },
    ]);
    const again = planRoomNotifications([{ host: alice, roomId: 'r1', createdAt: 260, live: true }], { roomLiveSeen: first.roomLiveSeen, roomsInitialized: true });
    expect(again.notifications).toEqual([]);
  });

  it('forgets an ended room so a later restart notifies again', () => {
    const ended = planRoomNotifications([{ host: alice, roomId: 'r1', createdAt: 300, live: false }], { roomLiveSeen: { [`${alice}:r1`]: 200 }, roomsInitialized: true });
    expect(ended.notifications).toEqual([]);
    expect(ended.roomLiveSeen).toEqual({});
    const restart = planRoomNotifications([{ host: alice, roomId: 'r1', createdAt: 400, live: true }], { roomLiveSeen: ended.roomLiveSeen, roomsInitialized: true });
    expect(restart.notifications.map(n => n.id)).toEqual([`room-live:${alice}:r1:400`]);
  });
});

describe('parseZapReceipts', () => {
  const providerKey = generateSecretKey();
  const senderKey = generateSecretKey();
  const sender = finalizeEvent({ kind: 1, created_at: now, tags: [], content: '' }, senderKey).pubkey;

  function receipt(opts: { to?: string; requestTo?: string; receiptTags?: string[][]; amountMsat?: number; content?: string; withDescription?: boolean; createdAt?: number } = {}): NostrEvent {
    const request = finalizeEvent({
      kind: 9734,
      created_at: now,
      content: opts.content ?? 'great track',
      tags: [['amount', String(opts.amountMsat ?? 21000)], ['p', opts.requestTo ?? opts.to ?? self]],
    }, senderKey);
    const tags = [
      ['p', opts.to ?? self],
      ['P', request.pubkey],
      ...(opts.withDescription === false ? [] : [['description', JSON.stringify(request)]]),
      ...(opts.receiptTags ?? []),
    ];
    return JSON.parse(JSON.stringify(finalizeEvent({ kind: 9735, created_at: opts.createdAt ?? now + 5, tags, content: '' }, providerKey))) as NostrEvent;
  }

  it('reads amount, sender and message from a receipt addressed to you', () => {
    const parsed = parseZapReceipts([receipt()], { self });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ sender, sats: 21, message: 'great track', createdAt: now + 5 });
  });

  it('drops receipts for others, other kinds and forged receipts', () => {
    const forged = { ...receipt(), sig: '1'.repeat(128) };
    const unrelated = JSON.parse(JSON.stringify(finalizeEvent({ kind: 9735, created_at: now, tags: [['p', self]], content: '' }, providerKey))) as NostrEvent;
    const parsed = parseZapReceipts([
      receipt({ to: alice }),
      forged,
      unrelated, // no description, so no zap request carries an amount
    ], { self });
    expect(parsed).toEqual([]);
  });

  it('keeps a receipt without a description when it has a valid amount elsewhere', () => {
    // No description means no zap request: sender is unknown, amount comes from the receipt tag.
    const noRequest = receipt({ withDescription: false, receiptTags: [['amount', '21000']] });
    expect(parseZapReceipts([noRequest], { self })).toEqual([
      { id: noRequest.id, sats: 21, createdAt: now + 5 },
    ]);
  });

  it('drops a receipt whose attached zap request is not signed for you', () => {
    const addressedElsewhere = receipt({ requestTo: alice });
    const valid = receipt();
    const description = valid.tags.find(([name]) => name === 'description')?.[1] ?? '';
    const tampered = { ...(JSON.parse(description) as Record<string, unknown>), content: 'forged message' };
    const forgedInner = JSON.parse(JSON.stringify(finalizeEvent({
      kind: 9735,
      created_at: now + 5,
      tags: [['p', self], ['description', JSON.stringify(tampered)]],
      content: '',
    }, providerKey))) as NostrEvent;
    expect(parseZapReceipts([addressedElsewhere, forgedInner], { self })).toEqual([]);
  });
});

describe('planZapNotifications', () => {
  const r = { id: 'z1', sender: alice, sats: 21, message: 'hi', createdAt: 150 };

  it('starts from the first poll time without notifying old receipts', () => {
    const plan = planZapNotifications([{ ...r, createdAt: now - 100 }], { zapSince: null, knownZaps: [] }, { now, self });
    expect(plan.notifications).toEqual([]);
    expect(plan.zapSince).toBe(now);
    expect(plan.knownZaps).toEqual(['z1']);
  });

  it('notifies for new receipts once and ignores self-zaps', () => {
    const plan = planZapNotifications([
      { ...r, createdAt: now + 5 },
      { ...r, id: 'z2', createdAt: now + 6 },
      { ...r, id: 'z3', sender: self, createdAt: now + 7 },
      { ...r, createdAt: now + 8, id: 'z4', sender: undefined },
    ], { zapSince: now, knownZaps: [] }, { now: now + 10, self });
    expect(plan.notifications.map(n => n.id)).toEqual(['zap:z4', 'zap:z2', 'zap:z1']);
    const anonymous = plan.notifications.find(n => n.id === 'zap:z4');
    expect(anonymous?.sats).toBe(21);
    expect(anonymous?.sender).toBeUndefined();
    const again = planZapNotifications([{ ...r, createdAt: now + 5 }], { zapSince: plan.zapSince, knownZaps: plan.knownZaps }, { now: now + 20, self });
    expect(again.notifications).toEqual([]);
  });
});

describe('planReleaseNotifications', () => {
  const tuniverse = { source: 'tuniverse', artistId: '42', artist: 'New Album', newestItemAt: 500 } as const;

  it('records first-run baselines without notifying', () => {
    const plan = planReleaseNotifications([tuniverse], { feedNewest: {}, feedsInitialized: false });
    expect(plan.notifications).toEqual([]);
    expect(plan.feedNewest).toEqual({ 'tuniverse:42': 500 });
    expect(plan.feedsInitialized).toBe(true);
  });

  it('notifies when a followed artist publishes something newer', () => {
    const plan = planReleaseNotifications([{ ...tuniverse, newestItemAt: 900 }], { feedNewest: { 'tuniverse:42': 500 }, feedsInitialized: true });
    expect(plan.notifications).toEqual([
      { type: 'release', id: 'release:tuniverse:42:900', source: 'tuniverse', artistId: '42', artist: 'New Album', createdAt: 900, read: false },
    ]);
    const same = planReleaseNotifications([tuniverse], { feedNewest: plan.feedNewest, feedsInitialized: true });
    expect(same.notifications).toEqual([]);
    const older = planReleaseNotifications([{ ...tuniverse, newestItemAt: 100 }], { feedNewest: plan.feedNewest, feedsInitialized: true });
    expect(older.notifications).toEqual([]);
    expect(older.feedNewest).toEqual({ 'tuniverse:42': 900 });
  });

  it('covers Tuniverse, Wavlake and Nostr artists separately and seeds newly followed artists silently', () => {
    const wavlakeId = '12345678-1234-1234-1234-123456789abc';
    const seeded = planReleaseNotifications([
      { source: 'tuniverse', artistId: '42', artist: 'Feed', newestItemAt: 500 },
      { source: 'wavlake', artistId: wavlakeId, artist: 'Lake Artist', newestItemAt: 600 },
      { source: 'nostr', artistId: alice, artist: 'Nostr Artist', newestItemAt: 700, itemTitle: 'First' },
    ], { feedNewest: {}, feedsInitialized: false });
    expect(seeded.feedNewest).toEqual({ 'tuniverse:42': 500, [`wavlake:${wavlakeId}`]: 600, [`nostr:${alice}`]: 700 });

    const plan = planReleaseNotifications([
      { source: 'wavlake', artistId: wavlakeId, artist: 'Lake Artist', newestItemAt: 800, itemTitle: 'New Song' },
      { source: 'nostr', artistId: alice, artist: 'Nostr Artist', newestItemAt: 850, itemTitle: 'Second' },
      { source: 'nostr', artistId: bob, artist: 'Newly Followed', newestItemAt: 999 },
      { source: 'tuniverse', artistId: '42', artist: 'Feed', newestItemAt: 500 },
    ], { feedNewest: seeded.feedNewest, feedsInitialized: true });
    expect(plan.notifications).toEqual([
      { type: 'release', id: `release:nostr:${alice}:850`, source: 'nostr', artistId: alice, artist: 'Nostr Artist', itemTitle: 'Second', createdAt: 850, read: false },
      { type: 'release', id: `release:wavlake:${wavlakeId}:800`, source: 'wavlake', artistId: wavlakeId, artist: 'Lake Artist', itemTitle: 'New Song', createdAt: 800, read: false },
    ]);
    expect(plan.feedNewest).toEqual({
      ...seeded.feedNewest,
      [`wavlake:${wavlakeId}`]: 800,
      [`nostr:${alice}`]: 850,
      [`nostr:${bob}`]: 999,
    });
  });

  it('ignores feeds without a publish date', () => {
    const plan = planReleaseNotifications([{ ...tuniverse, newestItemAt: undefined }], { feedNewest: { 'tuniverse:42': 500 }, feedsInitialized: true });
    expect(plan.notifications).toEqual([]);
    expect(plan.feedNewest).toEqual({ 'tuniverse:42': 500 });
  });

  it('carries a well-formed item id so the notification can open the release, and drops malformed ones', () => {
    const wavlakeId = '12345678-1234-1234-1234-123456789abc';
    const otherWavlake = '07822f2e-bfb4-40a4-9ca5-d0afd74c3caf';
    const plan = planReleaseNotifications([
      { source: 'nostr', artistId: alice, artist: 'Nostr Artist', newestItemAt: 850, itemTitle: 'Second', itemId: 'c'.repeat(64) },
      { source: 'wavlake', artistId: wavlakeId, artist: 'Lake Artist', newestItemAt: 800, itemId: `wavlake:${wavlakeId}` },
      { source: 'tuniverse', artistId: '42', artist: 'Feed', newestItemAt: 820, itemId: 'podcast-index:episode:id:16795088' },
      // Ids that do not match their source's shape are not stored; the release still notifies.
      { source: 'nostr', artistId: bob, artist: 'Bob', newestItemAt: 830, itemId: 'https://evil.example/track' },
      { source: 'wavlake', artistId: otherWavlake, artist: 'Other', newestItemAt: 840, itemId: 'a'.repeat(64) },
    ], { feedNewest: { [`nostr:${alice}`]: 1, [`wavlake:${wavlakeId}`]: 1, 'tuniverse:42': 1, [`nostr:${bob}`]: 1, [`wavlake:${otherWavlake}`]: 1 }, feedsInitialized: true });
    expect(plan.notifications).toEqual([
      { type: 'release', id: `release:nostr:${alice}:850`, source: 'nostr', artistId: alice, artist: 'Nostr Artist', itemTitle: 'Second', itemId: 'c'.repeat(64), createdAt: 850, read: false },
      { type: 'release', id: `release:wavlake:${otherWavlake}:840`, source: 'wavlake', artistId: otherWavlake, artist: 'Other', createdAt: 840, read: false },
      { type: 'release', id: `release:nostr:${bob}:830`, source: 'nostr', artistId: bob, artist: 'Bob', createdAt: 830, read: false },
      { type: 'release', id: 'release:tuniverse:42:820', source: 'tuniverse', artistId: '42', artist: 'Feed', itemId: 'podcast-index:episode:id:16795088', createdAt: 820, read: false },
      { type: 'release', id: `release:wavlake:${wavlakeId}:800`, source: 'wavlake', artistId: wavlakeId, artist: 'Lake Artist', itemId: `wavlake:${wavlakeId}`, createdAt: 800, read: false },
    ]);
  });
});

describe('releaseItemPath', () => {
  it('opens a release item on the audio page by its id', () => {
    expect(releaseItemPath({ source: 'nostr', itemId: 'c'.repeat(64) })).toBe(`/audio?track=${'c'.repeat(64)}`);
    expect(releaseItemPath({ source: 'wavlake', itemId: 'wavlake:12345678-1234-1234-1234-123456789abc' })).toBe('/audio?track=wavlake%3A12345678-1234-1234-1234-123456789abc');
    expect(releaseItemPath({ source: 'tuniverse', itemId: 'podcast-index:episode:id:16795088' })).toBe('/audio?track=podcast-index%3Aepisode%3Aid%3A16795088');
  });

  it('refuses a missing id or one that does not match its source', () => {
    expect(releaseItemPath({ source: 'nostr' })).toBeUndefined();
    expect(releaseItemPath({ source: 'tuniverse', itemId: 'javascript:alert(1)' })).toBeUndefined();
    expect(releaseItemPath({ source: 'wavlake', itemId: 'podcast-index:episode:id:1' })).toBeUndefined();
    expect(releaseItemPath({ source: 'nostr', itemId: 'C'.repeat(64) })).toBeUndefined();
  });
});

describe('parseNostrArtistReleases', () => {
  const track = (overrides: Partial<{ pubkey: string; created_at: number; title: string; artist: string; url: string; kind: number; id: string }> = {}) => event({
    id: overrides.id ?? 'd'.repeat(64),
    kind: overrides.kind ?? 32123,
    pubkey: overrides.pubkey ?? alice,
    created_at: overrides.created_at ?? 100,
    tags: [
      ['d', `track-${overrides.created_at ?? 100}`],
      ['title', overrides.title ?? 'Song'],
      ['artist', overrides.artist ?? 'Alice'],
      ['url', overrides.url ?? 'https://cdn.example.com/song.mp3'],
    ],
  });

  it('takes the newest audio track per followed Nostr artist, with the event id that opens it', () => {
    const releases = parseNostrArtistReleases([
      track({ id: '1'.repeat(64), created_at: 100, title: 'Old Song' }),
      track({ id: '2'.repeat(64), created_at: 300, title: 'New Song', artist: 'Alice' }),
      track({ id: '3'.repeat(64), pubkey: bob, created_at: 400, title: 'Bob Track' }),
      // Not followed (people set only is not passed here) and self are ignored.
      track({ pubkey: carol, created_at: 500, title: 'Carol Track' }),
      track({ pubkey: self, created_at: 600, title: 'Own Track' }),
      // A kind 31337 event without audio data is not a track.
      event({ kind: 31337, pubkey: alice, created_at: 700, tags: [['d', 'score'], ['title', 'Game score: 99']], content: 'score' }),
    ], { artists: [alice, bob, self], self });
    expect(releases).toEqual([
      { source: 'nostr', artistId: bob, artist: 'Alice', newestItemAt: 400, itemTitle: 'Bob Track', itemId: '3'.repeat(64) },
      { source: 'nostr', artistId: alice, artist: 'Alice', newestItemAt: 300, itemTitle: 'New Song', itemId: '2'.repeat(64) },
    ]);
  });

  it('omits the item id when an event does not carry a hex id', () => {
    const releases = parseNostrArtistReleases([track({ id: 'not-an-event-id' })], { artists: [alice], self });
    expect(releases).toEqual([
      { source: 'nostr', artistId: alice, artist: 'Alice', newestItemAt: 100, itemTitle: 'Song' },
    ]);
  });

  it('returns nothing when no followed artist has an audio track', () => {
    expect(parseNostrArtistReleases([], { artists: [alice], self })).toEqual([]);
    expect(parseNostrArtistReleases([track({ pubkey: carol })], { artists: [alice], self })).toEqual([]);
  });
});

describe('planModerationNotifications', () => {
  const entries: ModerationEntry[] = [{ list: 'artists', moderator: alice, action: 'block', subject: bob, at: now }];

  it('seeds first run without notifying, including own entries', () => {
    const plan = planModerationNotifications([...entries, { list: 'audiobooks', moderator: self, action: 'block', subject: 'book1', at: now }], { moderationSeen: [], moderationInitialized: false }, { self });
    expect(plan.notifications).toEqual([]);
    expect(plan.moderationSeen).toHaveLength(2);
    expect(plan.moderationInitialized).toBe(true);
  });

  it('notifies for new actions by the other moderator only', () => {
    const seeded = planModerationNotifications(entries, { moderationSeen: [], moderationInitialized: false }, { self });
    const plan = planModerationNotifications([
      ...entries,
      { list: 'artists', moderator: alice, action: 'unblock', subject: bob, at: now + 10 },
      { list: 'artists', moderator: self, action: 'block', subject: carol, at: now + 11 },
      { list: 'audiobooks', moderator: alice, action: 'block', subject: 'book1', at: now + 12 },
    ], { moderationSeen: seeded.moderationSeen, moderationInitialized: true }, { self });
    expect(plan.notifications.map(n => `${n.list}:${n.action}:${n.subject}`)).toEqual(['audiobooks:block:book1', 'artists:unblock:' + bob]);
    expect(plan.notifications.every(n => n.moderator === alice && n.read === false)).toBe(true);
  });

  it('does not repeat an already seen action', () => {
    const seeded = planModerationNotifications(entries, { moderationSeen: [], moderationInitialized: false }, { self });
    const again = planModerationNotifications(entries, { moderationSeen: seeded.moderationSeen, moderationInitialized: true }, { self });
    expect(again.notifications).toEqual([]);
  });
});

describe('parseModerationEntries', () => {
  it('ignores anything that is not a signed moderator list', () => {
    const key = generateSecretKey();
    const fakeList = JSON.parse(JSON.stringify(finalizeEvent({
      kind: 30078,
      created_at: now,
      content: '',
      tags: [['d', 'ostrify-artist-blocklist-v1'], ['p', bob, 'block', String(now)]],
    }, key))) as NostrEvent;
    expect(parseModerationEntries([])).toEqual([]);
    expect(parseModerationEntries([fakeList])).toEqual([]);
  });
});

describe('notification store', () => {
  const follow: FollowNotification = { type: 'follow', id: 'f1', pubkey: alice, createdAt: 100, read: false };
  const zap: AppNotification = { type: 'zap', id: 'z1', sender: bob, sats: 21, createdAt: 200, read: false };

  it('returns an empty store for missing or corrupt data', () => {
    expect(parseNotificationStore(null)).toEqual(emptyNotificationStore());
    expect(parseNotificationStore('not json')).toEqual(emptyNotificationStore());
    expect(parseNotificationStore('[]')).toEqual(emptyNotificationStore());
  });

  it('upgrades a v1 store, turning untagged items into follow notifications', () => {
    const legacy = JSON.stringify({ initialized: true, knownFollowers: [alice], notifications: [{ id: 'f1', pubkey: alice, createdAt: 100, read: true }] });
    const store = parseNotificationStore(legacy);
    expect(store.initialized).toBe(true);
    expect(store.knownFollowers).toEqual([alice]);
    expect(store.notifications).toEqual([{ ...follow, read: true }]);
    expect(store.roomsInitialized).toBe(false);
    expect(store.zapSince).toBeNull();
  });

  it('drops malformed notifications and keeps valid ones', () => {
    const store = parseNotificationStore(JSON.stringify({
      initialized: true,
      knownFollowers: [alice, 'nope'],
      notifications: [follow, zap, { ...follow, id: 'huge', createdAt: 9_000_000_000_000 }, { type: 'zap', id: 'bad', createdAt: 1, read: false }, { type: 'room-live', id: 'r', host: 'x', roomId: 'r1', createdAt: 1, read: false }, { type: 'unknown', id: 'u', createdAt: 1, read: false }],
    }));
    expect(store.notifications.map(n => n.id)).toEqual(['f1', 'z1']);
    expect(store.knownFollowers).toEqual([alice]);
  });

  it('caps stored release and room watermarks', () => {
    const feedNewest = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`tuniverse:${index + 1}`, index + 1]));
    const roomLiveSeen = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`${alice}:r${index}`, index + 1]));
    const store = parseNotificationStore(JSON.stringify({ feedNewest, roomLiveSeen }));
    expect(Object.keys(store.feedNewest)).toHaveLength(500);
    expect(Object.keys(store.roomLiveSeen)).toHaveLength(500);
    expect(store.feedNewest['tuniverse:600']).toBe(600);
    expect(store.feedNewest['tuniverse:1']).toBeUndefined();
  });

  it('upgrades release data saved before Wavlake and Nostr sources existed', () => {
    const wavlakeId = '12345678-1234-1234-1234-123456789abc';
    const store = parseNotificationStore(JSON.stringify({
      feedNewest: { '42': 500, 'tuniverse:77': 600, nonsense: 1, [`nostr:${alice}`]: 700, [`wavlake:${wavlakeId}`]: 800 },
      notifications: [{ type: 'release', id: 'release:42:500', feedId: '42', feedTitle: 'Old Feed', createdAt: 500, read: true }],
    }));
    expect(store.feedNewest).toEqual({ 'tuniverse:42': 500, 'tuniverse:77': 600, [`nostr:${alice}`]: 700, [`wavlake:${wavlakeId}`]: 800 });
    expect(store.notifications).toEqual([
      { type: 'release', id: 'release:42:500', source: 'tuniverse', artistId: '42', artist: 'Old Feed', createdAt: 500, read: true },
    ]);
  });

  it('keeps release notifications for known sources and drops unknown ones', () => {
    const wavlakeId = '12345678-1234-1234-1234-123456789abc';
    const store = parseNotificationStore(JSON.stringify({
      notifications: [
        { type: 'release', id: 'r1', source: 'spotify', artistId: 'x', artist: 'y', createdAt: 1, read: false },
        { type: 'release', id: 'r2', source: 'nostr', artistId: alice, artist: 'Alice', itemTitle: 'Song', itemId: 'c'.repeat(64), createdAt: 2, read: false },
        { type: 'release', id: 'r3', source: 'wavlake', artistId: 'not-a-uuid', artist: 'Lake', createdAt: 3, read: false },
        { type: 'release', id: 'r4', source: 'wavlake', artistId: wavlakeId, artist: 'Lake', itemId: `wavlake:${wavlakeId}`, createdAt: 4, read: true },
        // An item id that does not match its source is not kept.
        { type: 'release', id: 'r5', source: 'tuniverse', artistId: '42', artist: 'Feed', itemTitle: 'Episode', itemId: 'https://evil.example/episode', createdAt: 5, read: false },
        { type: 'release', id: 'r6', source: 'tuniverse', artistId: '42', artist: 'Feed', itemId: 'podcast-index:episode:id:16795088', createdAt: 6, read: false },
      ],
    }));
    expect(store.notifications).toEqual([
      { type: 'release', id: 'r2', source: 'nostr', artistId: alice, artist: 'Alice', itemTitle: 'Song', itemId: 'c'.repeat(64), createdAt: 2, read: false },
      { type: 'release', id: 'r4', source: 'wavlake', artistId: wavlakeId, artist: 'Lake', itemId: `wavlake:${wavlakeId}`, createdAt: 4, read: true },
      { type: 'release', id: 'r5', source: 'tuniverse', artistId: '42', artist: 'Feed', itemTitle: 'Episode', createdAt: 5, read: false },
      { type: 'release', id: 'r6', source: 'tuniverse', artistId: '42', artist: 'Feed', itemId: 'podcast-index:episode:id:16795088', createdAt: 6, read: false },
    ]);
  });

  it('merges, dedupes and sorts by newest first, capped at 100', () => {
    const many: AppNotification[] = Array.from({ length: 120 }, (_, index) => ({ ...follow, id: `n${index}`, createdAt: index }));
    const merged = mergeNotifications([follow], [zap, { ...follow, read: true }, ...many]);
    expect(merged).toHaveLength(100);
    expect(merged[0].id).toBe('z1');
    expect(merged[1].id).toBe('n119');
    expect(merged.some(item => item.id === 'n0')).toBe(false);
    expect(merged.filter(item => item.id === 'f1')).toHaveLength(1);
    expect(merged.find(item => item.id === 'f1')?.read).toBe(false);
    expect(merged.find(item => item.id === 'z1')?.createdAt).toBe(200);
  });

  it('remembers cleared notification ids across reloads', () => {
    const store = parseNotificationStore(JSON.stringify({ notifications: [follow, zap], clearedIds: ['old'] }));
    const cleared = clearNotificationStore(store);
    expect(cleared.notifications).toEqual([]);
    expect(cleared.clearedIds).toEqual(['old', 'f1', 'z1']);
    expect(parseNotificationStore(JSON.stringify(cleared)).clearedIds).toEqual(['old', 'f1', 'z1']);
  });
});
