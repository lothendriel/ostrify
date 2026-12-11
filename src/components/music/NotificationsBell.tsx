import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { Bell, Trash2, UserRoundPlus, X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { getUserRelayUrls } from '@/lib/appRelays';
import { isNewerReplaceableEvent, queryLibraryEvents } from '@/lib/libraryQuery';
import { fetchWriteRelayLists, outboxRelaysForCheck, recordFriendRelayResult } from '@/lib/friendRelays';
import { useAuthor } from '@/hooks/useAuthor';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SheetHeader } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';

type FollowNotification = {
  id: string;
  pubkey: string;
  createdAt: number;
  read: boolean;
};

type NotificationStore = {
  initialized: boolean;
  knownFollowers: string[];
  notifications: FollowNotification[];
};

const STORAGE_KEY_PREFIX = 'ostrify-device-notifications-v1:';
const EMPTY_STORE: NotificationStore = { initialized: false, knownFollowers: [], notifications: [] };
const HEX_PUBKEY = /^[0-9a-f]{64}$/;
const OSTRIFY_FOLLOW_SET_IDS = ['ostrify-artists', 'ostrify-people'];
const NOTIFICATIONS_UPDATED_EVENT = 'ostrify-notifications-updated';

function readStore(pubkey: string): NotificationStore {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${pubkey}`);
    if (!raw) return EMPTY_STORE;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return EMPTY_STORE;
    const value = parsed as Record<string, unknown>;
    const knownFollowers = Array.isArray(value.knownFollowers)
      ? value.knownFollowers.filter((key): key is string => typeof key === 'string' && HEX_PUBKEY.test(key))
      : [];
    const notifications = Array.isArray(value.notifications)
      ? value.notifications.filter((item): item is FollowNotification => {
          if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
          const notification = item as Record<string, unknown>;
          return typeof notification.id === 'string' &&
            typeof notification.pubkey === 'string' && HEX_PUBKEY.test(notification.pubkey) &&
            typeof notification.createdAt === 'number' && Number.isSafeInteger(notification.createdAt) && notification.createdAt > 0 &&
            typeof notification.read === 'boolean';
        }).slice(0, 100)
      : [];
    return { initialized: value.initialized === true, knownFollowers, notifications };
  } catch {
    return EMPTY_STORE;
  }
}

function writeStore(pubkey: string, store: NotificationStore): void {
  try {
    window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${pubkey}`, JSON.stringify(store));
    window.dispatchEvent(new Event(NOTIFICATIONS_UPDATED_EVENT));
  } catch {
    // Notifications still work for this session when storage is unavailable.
  }
}

function useNotificationsModel() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const queryClient = useQueryClient();
  const [accountStore, setAccountStore] = useState<{ pubkey: string; store: NotificationStore } | null>(() =>
    user ? { pubkey: user.pubkey, store: readStore(user.pubkey) } : null,
  );
  const readRelays = [...new Set([
    ...config.relayMetadata.relays.filter(relay => relay.read).map(relay => relay.url),
    ...getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user?.pubkey ?? '', 'read', config.excludedUserRelayUrls, config.excludedUserRelayPubkey),
  ])].sort();
  const relayKey = readRelays.join('|');
  const followQuery = useQuery({
    queryKey: ['ostrify-notifications-follow-events', user?.pubkey ?? '', relayKey],
    enabled: !!user && !!relayKey,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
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
        queryFn: () => fetchWriteRelayLists(nostr, readRelays, candidateAuthors, AbortSignal.timeout(8000)),
      });
      const extraRelays = outboxRelaysForCheck(lists, readRelays);
      const outbox = extraRelays.length
        ? await queryLibraryEvents(nostr, extraRelays, setFilters, AbortSignal.any([querySignal, AbortSignal.timeout(8000)]), { waitForAll: true })
        : null;
      for (const url of extraRelays) recordFriendRelayResult(url, outbox?.completedRelays.includes(url) ?? false);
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

  useEffect(() => {
    if (!user) {
      setAccountStore(null);
      return;
    }
    setAccountStore({ pubkey: user.pubkey, store: readStore(user.pubkey) });
  }, [user?.pubkey]);

  useEffect(() => {
    if (!user || !followQuery.data) return;
    const previous = readStore(user.pubkey);
    const currentAuthors = [...new Set(followQuery.data.map(event => event.pubkey))];
    const newNotifications = previous.initialized
      ? followQuery.data
          .filter(event => !previous.knownFollowers.includes(event.pubkey))
          .map(event => ({ id: event.id, pubkey: event.pubkey, createdAt: event.created_at, read: false }))
      : [];
    const notifications = [...newNotifications, ...previous.notifications]
      .filter((notification, index, all) => all.findIndex(item => item.id === notification.id) === index)
      .slice(0, 100);
    const next: NotificationStore = {
      initialized: true,
      knownFollowers: [...new Set([...previous.knownFollowers, ...currentAuthors])],
      notifications,
    };
    writeStore(user.pubkey, next);
    setAccountStore({ pubkey: user.pubkey, store: next });
  }, [user?.pubkey, followQuery.data]);

  useEffect(() => {
    const refresh = () => {
      if (user) setAccountStore({ pubkey: user.pubkey, store: readStore(user.pubkey) });
    };
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [user?.pubkey]);

  const store = accountStore && accountStore.pubkey === user?.pubkey ? accountStore.store : EMPTY_STORE;
  const unreadCount = store.notifications.filter(notification => !notification.read).length;
  const markAllRead = () => {
    if (!user) return;
    const next = { ...store, notifications: store.notifications.map(notification => ({ ...notification, read: true })) };
    writeStore(user.pubkey, next);
    setAccountStore({ pubkey: user.pubkey, store: next });
  };
  const clearNotifications = () => {
    if (!user || store.notifications.length === 0) return;
    const next = { ...store, notifications: [] };
    writeStore(user.pubkey, next);
    setAccountStore({ pubkey: user.pubkey, store: next });
  };

  return { user, relayKey, followQuery, store, unreadCount, markAllRead, clearNotifications };
}

function FollowNotificationRow({ notification, close }: { notification: FollowNotification; close: () => void }) {
  const author = useAuthor(notification.pubkey);
  const metadata = author.data?.metadata;
  const name = metadata?.display_name || metadata?.name || genUserName(notification.pubkey);
  const avatar = sanitizeUrl(metadata?.picture);

  return <article className="flex items-center gap-3 rounded-xl border border-border/70 bg-card p-3">
    <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary text-sm font-semibold">
      {avatar ? <img src={avatar} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : name.slice(0, 1)}
    </div>
    <div className="min-w-0 flex-1">
      <Link to={`/${nip19.npubEncode(notification.pubkey)}`} onClick={close} className="font-semibold hover:underline">{name}</Link>
      <p className="text-sm text-muted-foreground">followed you on Ostrify</p>
      <time className="text-xs text-muted-foreground" dateTime={new Date(notification.createdAt * 1000).toISOString()}>
        {new Date(notification.createdAt * 1000).toLocaleString()}
      </time>
    </div>
    {!notification.read && <span aria-label="Unread" className="size-2 shrink-0 rounded-full bg-primary" />}
  </article>;
}

export function NotificationsBell({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { unreadCount } = useNotificationsModel();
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
  const { user, relayKey, followQuery, store, unreadCount, markAllRead, clearNotifications } = useNotificationsModel();
  return <section className="flex h-full min-w-0 flex-col overflow-hidden bg-card md:rounded-lg md:border md:border-border/70" aria-label="Ostrify notifications">
    <SheetHeader className="shrink-0 border-b border-border/70 px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 font-semibold"><Bell className="size-5 text-primary" /> Notifications</h2>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Close notifications" onClick={onClose}><X className="size-4" /></Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">Updates from Ostrify, saved only on this device.</p>
      <div className="flex flex-wrap items-center gap-1">
        {unreadCount > 0 && <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={markAllRead}>Mark all read</Button>}
        {store.notifications.length > 0 && <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs text-destructive hover:text-destructive" onClick={clearNotifications}><Trash2 className="mr-1 size-3.5" /> Clear</Button>}
      </div>
    </SheetHeader>
    <ScrollArea type="always" className="min-h-0 flex-1 px-4 py-4">
      {!user ? <div className="py-10 text-center"><Bell className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Sign in for notifications</p><p className="mt-1 text-sm text-muted-foreground">Ostrify follow notifications will appear here.</p></div>
        : !relayKey ? <div className="py-10 text-center"><Bell className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Notifications unavailable</p><p className="mt-1 text-sm text-muted-foreground">Enable a read relay to check for Ostrify follows.</p></div>
          : followQuery.isLoading ? <div className="space-y-3" aria-label="Loading notifications"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div>
            : followQuery.isError ? <div role="alert" className="py-8 text-center"><p className="font-semibold">Could not check for new follows</p><p className="mt-1 text-sm text-muted-foreground">Your saved notifications are still available below.</p><Button type="button" variant="link" onClick={() => void followQuery.refetch()}>Try again</Button>{store.notifications.length > 0 && <div className="mt-4 space-y-3">{store.notifications.map(notification => <FollowNotificationRow key={notification.id} notification={notification} close={onClose} />)}</div>}</div>
              : store.notifications.length > 0 ? <div className="space-y-3">{store.notifications.map(notification => <FollowNotificationRow key={notification.id} notification={notification} close={onClose} />)}</div>
                : <div className="py-10 text-center"><UserRoundPlus className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">You’re all caught up</p><p className="mt-1 text-sm text-muted-foreground">When someone follows you on Ostrify, it’ll show up here.</p></div>}
    </ScrollArea>
  </section>;
}
