import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { AlertCircle, Bell, Disc3, Radio, ShieldAlert, Trash2, UserRoundPlus, X, Zap } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { useAuthor } from '@/hooks/useAuthor';
import { getUserRelayUrls } from '@/lib/appRelays';
import { isNewerReplaceableEvent, queryLibraryEvents } from '@/lib/libraryQuery';
import { relayListsForAuthors, outboxRelaysForCheck } from '@/lib/outboxRelays';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { BLOCKLIST_ID, BLOCKLIST_MODERATOR_PUBKEYS } from '@/lib/artistBlocklist';
import { TAKEDOWN_LIST_ID } from '@/lib/audiobookTakedowns';
import { isModeratorHubUser } from '@/lib/moderatorHub';
import { ROOM_APP_TAG } from '@/lib/listeningRoom';
import { fetchPodcastIndexFeedSummary } from '@/lib/podcastIndexFeed';
import { fetchWavlakeArtistRelease } from '@/lib/wavlakeReleases';
import {
  LEGACY_NOTIFICATION_STORE_PREFIX,
  NOTIFICATION_STORE_PREFIX,
  NOSTR_TRACK_KINDS,
  OSTRIFY_FOLLOW_SET_IDS,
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
  type NotificationStore,
  type OwnFollows,
  type ReleaseSummary,
} from '@/lib/notifications';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SheetHeader } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const HEX_PUBKEY = /^[0-9a-f]{64}$/;
const NOTIFICATIONS_UPDATED_EVENT = 'ostrify-notifications-updated';
const MAX_REMOTE_ARTISTS = 8;

function readStore(pubkey: string): NotificationStore {
  try {
    const raw = window.localStorage.getItem(`${NOTIFICATION_STORE_PREFIX}${pubkey}`)
      ?? window.localStorage.getItem(`${LEGACY_NOTIFICATION_STORE_PREFIX}${pubkey}`);
    return parseNotificationStore(raw);
  } catch {
    return emptyNotificationStore();
  }
}

function writeStore(pubkey: string, store: NotificationStore): void {
  try {
    window.localStorage.setItem(`${NOTIFICATION_STORE_PREFIX}${pubkey}`, JSON.stringify(store));
    window.dispatchEvent(new Event(NOTIFICATIONS_UPDATED_EVENT));
  } catch {
    // Notifications still work for this session when storage is unavailable.
  }
}

/** Process each query result once, even though the bell (desktop and mobile) and panel each mount this model. */
const processedSnapshots = new Map<string, string>();

function alreadyProcessed(scope: string, pubkey: string, snapshot: string): boolean {
  const key = `${scope}:${pubkey}`;
  if (processedSnapshots.get(key) === snapshot) return true;
  if (processedSnapshots.size > 50) processedSnapshots.clear();
  processedSnapshots.set(key, snapshot);
  return false;
}

/** Poll often while the notifications panel is open, less often otherwise. React Query pauses intervals in hidden tabs. */
function pollInterval(active: boolean, activeMs: number, idleMs: number): number {
  return active ? activeMs : idleMs;
}

function useNotificationsModel(active = false) {
  const { user } = useCurrentUser();
  const userPubkey = user?.pubkey;
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const [accountStore, setAccountStore] = useState<{ pubkey: string; store: NotificationStore } | null>(() =>
    user ? { pubkey: user.pubkey, store: readStore(user.pubkey) } : null,
  );
  const readRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelays),
  ])].sort();
  const writeRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.write).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'write', config.excludedUserRelays),
  ])].sort();
  const relayKey = readRelays.join('|');
  const extraRelayKey = [...new Set([...readRelays, ...writeRelays])].sort().join('|');
  const isModerator = isModeratorHubUser(user?.pubkey);
  const followQuery = useQuery({
    queryKey: ['ostrify-notifications-follow-events', user?.pubkey ?? '', relayKey],
    enabled: !!user && !!relayKey,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: () => pollInterval(active, 60_000, 300_000),
    retry: 1,
    queryFn: async ({ signal }) => {
      if (!user) return [];
      const querySignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      // Candidates are found on our read relays; we can't know in advance where an unknown follower publishes.
      const candidateResult = await queryLibraryEvents(
        nostr,
        readRelays,
        [{ kinds: [30000], '#p': [user.pubkey], '#d': OSTRIFY_FOLLOW_SET_IDS, limit: 500 }],
        querySignal,
        { waitForAll: true },
      );
      const candidateEvents = candidateResult.events;
      const candidateAuthors = [...new Set(candidateEvents
        .filter(event => event.kind === 30000 && event.pubkey !== user.pubkey &&
          OSTRIFY_FOLLOW_SET_IDS.some(id => event.tags.some(([name, value]) => name === 'd' && value === id)) &&
          event.tags.some(([name, value]) => name === 'p' && value === user.pubkey))
        .map(event => event.pubkey))];
      if (!candidateAuthors.length) return [];
      // Each candidate's current follow sets are read from our read relays and from the write relays
      // they publish to. Missing data is never treated as an unfollow.
      const setFilters: NostrFilter[] = Array.from({ length: Math.ceil(candidateAuthors.length / 50) }, (_, index) => {
        const batch = candidateAuthors.slice(index * 50, index * 50 + 50);
        return { kinds: [30000], authors: batch, '#d': OSTRIFY_FOLLOW_SET_IDS, limit: batch.length * 10 };
      });
      const readSets = await queryLibraryEvents(nostr, readRelays, setFilters, querySignal, { waitForAll: true });
      const lists = await queryClient.fetchQuery({
        queryKey: ['outbox-notification-write-relays', candidateAuthors.join('|'), relayKey],
        staleTime: 10 * 60 * 1000,
        queryFn: () => relayListsForAuthors(nostr, readRelays, candidateAuthors, AbortSignal.timeout(8000)),
      });
      const extraRelays = outboxRelaysForCheck(lists, readRelays);
      const outbox = extraRelays.length
        ? await queryLibraryEvents(nostr, extraRelays, setFilters, AbortSignal.any([querySignal, AbortSignal.timeout(8000)]), { waitForAll: true })
        : null;
      const currentSets = [...readSets.events, ...(outbox?.events ?? [])];
      const latestSetsByAuthor = new Map<string, Map<string, NostrEvent>>();
      for (const event of currentSets) {
        if (event.kind !== 30000 || !candidateAuthors.includes(event.pubkey)) continue;
        const setId = event.tags.find(([name]) => name === 'd')?.[1];
        if (!setId || !OSTRIFY_FOLLOW_SET_IDS.includes(setId)) continue;
        const sets = latestSetsByAuthor.get(event.pubkey) ?? new Map<string, NostrEvent>();
        const existing = sets.get(setId);
        if (!existing || isNewerReplaceableEvent(event, existing)) sets.set(setId, event);
        latestSetsByAuthor.set(event.pubkey, sets);
      }
      const currentFollowers = [...latestSetsByAuthor].flatMap(([author, sets]) =>
        [...sets.values()]
          .filter(event => event.tags.some(([name, value]) => name === 'p' && value === user.pubkey))
          .map(event => ({ id: event.id, pubkey: author, created_at: event.created_at })),
      );
      const latestNotificationByAuthor = new Map<string, { id: string; pubkey: string; created_at: number }>();
      for (const event of currentFollowers) {
        const existing = latestNotificationByAuthor.get(event.pubkey);
        if (!existing || event.created_at > existing.created_at) latestNotificationByAuthor.set(event.pubkey, event);
      }
      return [...latestNotificationByAuthor.values()];
    },
  });

  // Cheap sources: zaps, followed hosts' rooms and (for moderators) shared moderation lists. One relay query round.
  const extrasQuery = useQuery({
    queryKey: ['ostrify-notifications-extras', user?.pubkey ?? '', extraRelayKey, isModerator],
    enabled: !!user && !!extraRelayKey,
    staleTime: 0,
    refetchOnWindowFocus: active,
    refetchInterval: () => pollInterval(active, 60_000, 300_000),
    retry: 1,
    queryFn: async ({ signal }): Promise<{ followed: OwnFollows; events: NostrEvent[] }> => {
      if (!user) return { followed: parseOwnFollows([], ''), events: [] };
      const querySignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      const relayUrls = extraRelayKey.split('|');
      const ownSets = await queryLibraryEvents(
        nostr,
        relayUrls,
        [{ kinds: [30000], authors: [user.pubkey], '#d': OSTRIFY_FOLLOW_SET_IDS, limit: 20 }],
        querySignal,
        { waitForAll: true },
      );
      const followed = parseOwnFollows(ownSets.events, user.pubkey);
      const filters: NostrFilter[] = [{ kinds: [9735], '#p': [user.pubkey], limit: 100 }];
      if (followed.pubkeys.length) {
        filters.push({ kinds: [30311], authors: followed.pubkeys, '#t': [ROOM_APP_TAG], limit: 300 });
      }
      if (followed.artistPubkeys.length) {
        filters.push({ kinds: [...NOSTR_TRACK_KINDS], authors: followed.artistPubkeys, limit: 200 });
      }
      if (isModerator) {
        filters.push({ kinds: [30078], authors: [...BLOCKLIST_MODERATOR_PUBKEYS], '#d': [BLOCKLIST_ID, TAKEDOWN_LIST_ID], limit: 20 });
      }
      const result = await queryLibraryEvents(nostr, relayUrls, filters, querySignal, { waitForAll: true });
      return { followed, events: result.events };
    },
  });

  // Tuniverse feeds (Podcast Index Worker) and Wavlake artists: one request per followed artist, at most every 10 minutes.
  const tuniverseKey = (extrasQuery.data?.followed.tuniverseFeedIds ?? []).slice(0, MAX_REMOTE_ARTISTS).join(',');
  const wavlakeKey = (extrasQuery.data?.followed.wavlakeArtistIds ?? []).slice(0, MAX_REMOTE_ARTISTS).join(',');
  const feedsQuery = useQuery({
    queryKey: ['ostrify-notifications-releases', user?.pubkey ?? '', tuniverseKey, wavlakeKey],
    enabled: !!user && !!(tuniverseKey || wavlakeKey),
    staleTime: 10 * 60_000,
    refetchInterval: () => pollInterval(active, 10 * 60_000, 30 * 60_000),
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }): Promise<ReleaseSummary[]> => {
      const feedIds = tuniverseKey.split(',').filter(Boolean);
      const wavlakeIds = wavlakeKey.split(',').filter(Boolean);
      const results = await Promise.allSettled([
        ...feedIds.map(async (feedId): Promise<ReleaseSummary> => {
          const feed = await fetchPodcastIndexFeedSummary(feedId, signal);
          return {
            source: 'tuniverse',
            artistId: feed.feedId,
            artist: feed.title,
            ...(feed.newestItemAt ? { newestItemAt: feed.newestItemAt } : {}),
            ...(feed.itemTitle ? { itemTitle: feed.itemTitle } : {}),
            ...(feed.itemId ? { itemId: feed.itemId } : {}),
          };
        }),
        ...wavlakeIds.map(feedId => fetchWavlakeArtistRelease(feedId, signal)),
      ]);
      if (signal.aborted) throw signal.reason;
      const feeds = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      if (!feeds.length) throw new Error('Followed artists are unavailable.');
      return feeds;
    },
  });

  useEffect(() => {
    const refresh = () => {
      if (userPubkey) setAccountStore({ pubkey: userPubkey, store: readStore(userPubkey) });
    };
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [userPubkey]);

  useEffect(() => {
    if (!userPubkey || !followQuery.data) return;
    if (alreadyProcessed('follow', userPubkey, String(followQuery.dataUpdatedAt))) return;
    const previous = readStore(userPubkey);
    const currentAuthors = [...new Set(followQuery.data.map(event => event.pubkey))];
    const newNotifications: AppNotification[] = previous.initialized
      ? followQuery.data
          .filter(event => !previous.knownFollowers.includes(event.pubkey) && !previous.clearedIds.includes(event.id))
          .map(event => ({ type: 'follow', id: event.id, pubkey: event.pubkey, createdAt: event.created_at, read: false }))
      : [];
    const next: NotificationStore = {
      ...previous,
      initialized: true,
      knownFollowers: [...new Set([...previous.knownFollowers, ...currentAuthors])],
      notifications: mergeNotifications(previous.notifications, newNotifications),
    };
    writeStore(userPubkey, next);
  }, [userPubkey, followQuery.data, followQuery.dataUpdatedAt]);

  useEffect(() => {
    if (!userPubkey) return;
    const data = extrasQuery.data;
    const feeds = feedsQuery.data;
    if (!data && !feeds) return;
    const snapshot = `${extrasQuery.dataUpdatedAt}:${feedsQuery.dataUpdatedAt}:${isModerator ? 1 : 0}`;
    if (alreadyProcessed('extras', userPubkey, snapshot)) return;
    let next = readStore(userPubkey);
    let changed = false;
    const add = (incoming: AppNotification[]) => {
      if (!incoming.length) return;
      const existing = new Set([...next.notifications.map(item => item.id), ...next.clearedIds]);
      const fresh = incoming.filter(item => !existing.has(item.id));
      if (!fresh.length) return;
      next = { ...next, notifications: mergeNotifications(next.notifications, fresh) };
      changed = true;
    };
    const setIfChanged = <K extends keyof NotificationStore>(key: K, value: NotificationStore[K]) => {
      if (JSON.stringify(next[key]) === JSON.stringify(value)) return;
      next = { ...next, [key]: value };
      changed = true;
    };

    if (data) {
      const self = userPubkey;
      const zaps = planZapNotifications(
        parseZapReceipts(data.events.filter(event => event.kind === 9735), { self }),
        { zapSince: next.zapSince, knownZaps: next.knownZaps },
        { now: Math.floor(Date.now() / 1000), self },
      );
      add(zaps.notifications);
      setIfChanged('zapSince', zaps.zapSince);
      setIfChanged('knownZaps', zaps.knownZaps);

      const rooms = planRoomNotifications(
        parseLatestRooms(data.events.filter(event => event.kind === 30311), { followed: data.followed.pubkeys, self }),
        { roomLiveSeen: next.roomLiveSeen, roomsInitialized: next.roomsInitialized },
      );
      add(rooms.notifications);
      setIfChanged('roomLiveSeen', rooms.roomLiveSeen);
      setIfChanged('roomsInitialized', rooms.roomsInitialized);

      if (isModerator) {
        const moderation = planModerationNotifications(
          parseModerationEntries(data.events.filter(event => event.kind === 30078)),
          { moderationSeen: next.moderationSeen, moderationInitialized: next.moderationInitialized },
          { self },
        );
        add(moderation.notifications);
        setIfChanged('moderationSeen', moderation.moderationSeen);
        setIfChanged('moderationInitialized', moderation.moderationInitialized);
      }
    }

    const nostrReleases = data ? parseNostrArtistReleases(data.events, { artists: data.followed.artistPubkeys, self: userPubkey }) : [];
    const releases = [...nostrReleases, ...(feeds ?? [])];
    if (releases.length) {
      const planned = planReleaseNotifications(releases, { feedNewest: next.feedNewest, feedsInitialized: next.feedsInitialized });
      add(planned.notifications);
      setIfChanged('feedNewest', planned.feedNewest);
      setIfChanged('feedsInitialized', planned.feedsInitialized);
    }

    if (changed) writeStore(userPubkey, next);
  }, [userPubkey, extrasQuery.data, extrasQuery.dataUpdatedAt, feedsQuery.data, feedsQuery.dataUpdatedAt, isModerator]);

  const store = accountStore && accountStore.pubkey === userPubkey
    ? accountStore.store
    : userPubkey ? readStore(userPubkey) : emptyNotificationStore();
  const unreadCount = store.notifications.filter(notification => !notification.read).length;
  const markAllRead = () => {
    if (!userPubkey) return;
    const current = readStore(userPubkey);
    if (current.notifications.length === 0) return;
    const next = { ...current, notifications: current.notifications.map(notification => ({ ...notification, read: true })) };
    writeStore(userPubkey, next);
  };
  const clearNotifications = () => {
    if (!userPubkey) return;
    const current = readStore(userPubkey);
    if (current.notifications.length === 0) return;
    writeStore(userPubkey, clearNotificationStore(current));
  };

  const tuniverseTotal = extrasQuery.data?.followed.tuniverseFeedIds.length ?? 0;
  const wavlakeTotal = extrasQuery.data?.followed.wavlakeArtistIds.length ?? 0;
  const releaseCoverage = {
    tuniverse: { covered: Math.min(tuniverseTotal, MAX_REMOTE_ARTISTS), total: tuniverseTotal },
    wavlake: { covered: Math.min(wavlakeTotal, MAX_REMOTE_ARTISTS), total: wavlakeTotal },
  };
  const checking = followQuery.isFetching || extrasQuery.isFetching || feedsQuery.isFetching;
  const checkError = followQuery.isError || extrasQuery.isError || feedsQuery.isError;
  const retryChecks = () => {
    void followQuery.refetch();
    void extrasQuery.refetch();
    if (feedsQuery.isError) void feedsQuery.refetch();
  };

  return { user, relayKey, isModerator, followQuery, extrasQuery, store, unreadCount, markAllRead, clearNotifications, releaseCoverage, checking, checkError, retryChecks };
}

function useAuthorInfo(pubkey: string | undefined) {
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;
  const hex = pubkey && HEX_PUBKEY.test(pubkey) ? pubkey : '';
  return {
    name: metadata?.display_name || metadata?.name || (hex ? genUserName(hex) : 'Someone'),
    avatar: sanitizeUrl(metadata?.picture),
  };
}

/** `relative` anchors the stretched item link of a release row (see `case 'release'` below). */
function RowShell({ read, children }: { read: boolean; children: ReactNode }) {
  return <article className="relative flex min-w-0 max-w-full items-center gap-3 rounded-xl border border-border/70 bg-card p-3">
    {children}
    {!read && <span aria-label="Unread" className="size-2 shrink-0 rounded-full bg-primary" />}
  </article>;
}

function AuthorAvatar({ name, avatar }: { name: string; avatar?: string }) {
  return <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary text-sm font-semibold">
    {avatar ? <img src={avatar} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : name.slice(0, 1)}
  </div>;
}

function NotificationTime({ createdAt }: { createdAt: number }) {
  const date = new Date(createdAt * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return <time className="text-xs text-muted-foreground" dateTime={date.toISOString()}>
    {date.toLocaleString()}
  </time>;
}

function NotificationRow({ notification, close }: { notification: AppNotification; close: () => void }) {
  const authorPubkey = notification.type === 'follow' ? notification.pubkey
    : notification.type === 'room-live' ? notification.host
      : notification.type === 'zap' ? notification.sender
        : notification.type === 'moderation' ? notification.moderator
          : notification.source === 'nostr' ? notification.artistId
            : undefined;
  const author = useAuthorInfo(authorPubkey);

  switch (notification.type) {
    case 'follow':
      return <RowShell read={notification.read}>
        <AuthorAvatar name={author.name} avatar={author.avatar} />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <Link to={`/${nip19.npubEncode(notification.pubkey)}`} onClick={close} className="font-semibold hover:underline">{author.name}</Link>
          <p className="text-sm text-muted-foreground">followed you on Ostrify</p>
          <NotificationTime createdAt={notification.createdAt} />
        </div>
      </RowShell>;
    case 'room-live': {
      const roomLink = `/rooms/${encodeURIComponent(notification.roomId)}?host=${encodeURIComponent(notification.host)}`;
      return <RowShell read={notification.read}>
        <AuthorAvatar name={author.name} avatar={author.avatar} />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <Link to={roomLink} onClick={close} className="font-semibold hover:underline">{author.name}</Link>
          <p className="flex items-center gap-1 text-sm text-muted-foreground"><Radio className="size-3.5 text-primary" /> started a party room</p>
          <NotificationTime createdAt={notification.createdAt} />
        </div>
      </RowShell>;
    }
    case 'zap':
      return <RowShell read={notification.read}>
        {notification.sender ? <AuthorAvatar name={author.name} avatar={author.avatar} /> : <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-secondary"><Zap className="size-5 text-primary" /></div>}
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {notification.sender
            ? <Link to={`/${nip19.npubEncode(notification.sender)}`} onClick={close} className="font-semibold hover:underline">{author.name}</Link>
            : <span className="font-semibold">Someone</span>}
          <p className="text-sm text-muted-foreground">zapped you <span className="font-medium text-foreground">⚡ {notification.sats.toLocaleString()} sats</span></p>
          {notification.message && <p className="truncate text-sm text-muted-foreground">“{notification.message}”</p>}
          <NotificationTime createdAt={notification.createdAt} />
        </div>
      </RowShell>;
    case 'release': {
      const artistLink = notification.source === 'tuniverse' ? `/tuniverse/artist/${notification.artistId}`
        : notification.source === 'wavlake' ? `/wavlake/artist/${notification.artistId}`
          : `/${nip19.npubEncode(notification.artistId)}`;
      const itemPath = releaseItemPath(notification);
      const sourceText = notification.source === 'tuniverse' ? 'has something new on Tuniverse'
        : notification.source === 'wavlake' ? 'released something new on Wavlake'
          : 'released a new track on Nostr';
      // The title link stretches over the whole row, so the notification opens the release from anywhere.
      // The artist link is lifted above it to keep opening the artist page.
      const linkFocus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
      return <RowShell read={notification.read}>
        {notification.source === 'nostr'
          ? <AuthorAvatar name={author.name} avatar={author.avatar} />
          : <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-secondary"><Disc3 className="size-5 text-primary" /></div>}
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <Link to={artistLink} onClick={close} className={cn('font-semibold hover:underline', linkFocus, itemPath && 'relative z-10')}>{notification.source === 'nostr' ? author.name : notification.artist}</Link>
          <p className="text-sm text-muted-foreground">{sourceText}</p>
          {notification.itemTitle && <p className="truncate text-sm">
            {itemPath
              ? <Link to={itemPath} onClick={close} title={`Open “${notification.itemTitle}”`} className={cn("font-medium after:absolute after:inset-0 after:rounded-xl after:content-[''] hover:underline", linkFocus)}>“{notification.itemTitle}”</Link>
              : <>“{notification.itemTitle}”</>}
          </p>}
          <NotificationTime createdAt={notification.createdAt} />
        </div>
      </RowShell>;
    }
    case 'moderation': {
      const detail = notification.list === 'artists'
        ? (notification.action === 'block' ? 'blocked an artist on the Ostrify blocklist' : 'unblocked an artist on the Ostrify blocklist')
        : (notification.action === 'block' ? 'took down an audiobook' : 'restored an audiobook');
      return <RowShell read={notification.read}>
        <AuthorAvatar name={author.name} avatar={author.avatar} />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <Link to="/moderator" onClick={close} className="font-semibold hover:underline">{author.name}</Link>
          <p className="flex items-center gap-1 text-sm text-muted-foreground"><ShieldAlert className="size-3.5 text-primary" /> {detail}</p>
          <NotificationTime createdAt={notification.createdAt} />
        </div>
      </RowShell>;
    }
  }
}

export function NotificationsBell({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { unreadCount } = useNotificationsModel(open);
  return <Button
    type="button"
    variant="ghost"
    size="icon"
    className={`relative rounded-full ${open ? 'bg-accent text-foreground' : ''}`}
    aria-label={`${open ? 'Close' : 'Open'} Ostrify notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
    aria-pressed={open}
    title="Ostrify notifications"
    onClick={onToggle}
  >
    <Bell className="size-5" />
    {unreadCount > 0 && <span className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">{unreadCount > 9 ? '9+' : unreadCount}</span>}
  </Button>;
}

export function NotificationsPanel({ onClose }: { onClose: () => void }) {
  const { user, relayKey, isModerator, followQuery, extrasQuery, store, unreadCount, markAllRead, clearNotifications, releaseCoverage, checking, checkError, retryChecks } = useNotificationsModel(true);
  const releaseLimitNotes = [
    releaseCoverage.tuniverse.total > releaseCoverage.tuniverse.covered
      ? `${releaseCoverage.tuniverse.total - releaseCoverage.tuniverse.covered} more Tuniverse artist${releaseCoverage.tuniverse.total - releaseCoverage.tuniverse.covered === 1 ? '' : 's'}`
      : '',
    releaseCoverage.wavlake.total > releaseCoverage.wavlake.covered
      ? `${releaseCoverage.wavlake.total - releaseCoverage.wavlake.covered} more Wavlake artist${releaseCoverage.wavlake.total - releaseCoverage.wavlake.covered === 1 ? '' : 's'}`
      : '',
  ].filter(Boolean);
  const hasNotifications = store.notifications.length > 0;
  return <section className="flex h-full min-w-0 flex-col overflow-hidden bg-card md:rounded-lg md:border md:border-border/70" aria-label="Ostrify notifications">
    <SheetHeader className="shrink-0 border-b border-border/70 px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 font-semibold"><Bell className="size-5 text-primary" /> Notifications</h2>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Close notifications" onClick={onClose}><X className="size-4" /></Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">Updates from Ostrify, saved only on this device.</p>
      {releaseLimitNotes.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Release alerts check the first {MAX_REMOTE_ARTISTS} followed artists per source; {releaseLimitNotes.join(' and ')} won’t alert.</p>}
      <div className="flex flex-wrap items-center gap-1">
        {unreadCount > 0 && <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={markAllRead}>Mark all read</Button>}
        {store.notifications.length > 0 && <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs text-destructive hover:text-destructive" onClick={clearNotifications}><Trash2 className="mr-1 size-3.5" /> Clear</Button>}
      </div>
    </SheetHeader>
    <ScrollArea type="always" className="min-h-0 flex-1 px-4 py-4 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full [&_[data-slot=scroll-area-viewport]>div]:min-w-0 [&_[data-slot=scroll-area-viewport]>div]:max-w-full">
      {!user ? <div className="py-10 text-center"><Bell className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Sign in for notifications</p><p className="mt-1 text-sm text-muted-foreground">Ostrify notifications will appear here.</p></div>
        : !relayKey ? <div className="py-10 text-center"><Bell className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Notifications unavailable</p><p className="mt-1 text-sm text-muted-foreground">Enable a read relay to check for Ostrify updates.</p></div>
          : followQuery.isLoading || extrasQuery.isLoading ? <div className="space-y-3" aria-label="Loading notifications"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div>
            : <>
                {checkError && <div role="alert" className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                  <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-sm font-medium">Couldn’t check for new notifications</p>
                    <p className="text-xs text-muted-foreground">{hasNotifications ? 'Showing saved notifications. Some newer updates may be missing.' : 'Some updates could not be checked. Try again in a moment.'}</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={checking} onClick={retryChecks}>{checking ? 'Checking…' : 'Try again'}</Button>
                </div>}
                {hasNotifications ? <div className={`space-y-3 ${checkError ? 'mt-3' : ''}`}>{store.notifications.map(notification => <NotificationRow key={notification.id} notification={notification} close={onClose} />)}</div>
                  : !checkError && <div className="py-10 text-center"><UserRoundPlus className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">You’re all caught up</p><p className="mt-1 text-sm text-muted-foreground">{isModerator ? 'New follows, zaps, party rooms, releases and moderation updates will show up here.' : 'New follows, zaps, party rooms and releases will show up here.'}</p></div>}
              </>}
    </ScrollArea>
  </section>;
}
