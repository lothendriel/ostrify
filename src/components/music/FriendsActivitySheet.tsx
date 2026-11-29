import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { Headphones, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SheetHeader } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { LISTENING_STATUS_CLEAR_RESULT_EVENT, useListeningSharing, type ListeningStatusClearResult } from '@/hooks/useListeningSharing';
import { useToast } from '@/hooks/useToast';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useFollowedPeople, useMutualPeople } from '@/hooks/useFollowedPeople';
import { useFriendStatuses } from '@/hooks/useFriendLibrary';
import { useAuthor } from '@/hooks/useAuthor';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';

function parseListeningStatus(status: string | undefined): { title: string; artist?: string } | undefined {
  if (!status) return undefined;
  const separator = status.lastIndexOf(' — ');
  if (separator < 0) return { title: status.trim() };
  const artist = status.slice(0, separator).trim();
  const title = status.slice(separator + 3).trim();
  return title ? { title, artist: artist || undefined } : { title: status.trim() };
}

function FriendActivity({ pubkey, status, close }: { pubkey: string; status?: string; close: () => void }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  const avatar = sanitizeUrl(data?.metadata?.picture);
  const listening = parseListeningStatus(status);
  return <article className="flex items-center gap-3 rounded-xl border border-border/70 bg-card p-2.5">
    <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary text-sm font-semibold">{avatar ? <img src={avatar} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : name.slice(0, 1)}</div>
    <div className="min-w-0 flex-1">
      <Link to={`/${nip19.npubEncode(pubkey)}`} onClick={close} className="block truncate text-sm font-semibold hover:underline">{name}</Link>
      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs">
        <Headphones className={`size-3 shrink-0 ${listening ? 'text-primary' : 'text-muted-foreground'}`} aria-hidden="true" />
        {listening ? <p className="min-w-0 truncate"><span className="font-medium text-foreground">{listening.title}</span>{listening.artist && <span className="text-muted-foreground"> · {listening.artist}</span>}</p> : <p className="truncate text-muted-foreground">Not listening right now</p>}
      </div>
    </div>
  </article>;
}

function ListeningSharingControl({ user }: { user: ReturnType<typeof useCurrentUser>["user"] }) {
  const sharing = useListeningSharing();
  const { toast } = useToast();
  const [clearResult, setClearResult] = useState<ListeningStatusClearResult | null>(null);
  const id = useId();

  useEffect(() => {
    const handleClearResult = (event: Event) => {
      const result = (event as CustomEvent<ListeningStatusClearResult>).detail;
      setClearResult(result);
      if (result.state === 'failed') {
        toast({ title: 'Status clearing update failed', description: 'Sharing is off in Ostrify, but an earlier public status may remain visible until it expires.', variant: 'destructive' });
      }
    };
    window.addEventListener(LISTENING_STATUS_CLEAR_RESULT_EVENT, handleClearResult);
    return () => window.removeEventListener(LISTENING_STATUS_CLEAR_RESULT_EVENT, handleClearResult);
  }, [toast]);

  return <div className="mb-4 space-y-2 rounded-xl border border-primary/30 bg-primary/5 p-3">
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-semibold">Share my listening activity</label>
        <p className={`text-xs font-medium ${user && sharing.enabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}`}>
          {!user ? 'Sign in to manage sharing' : sharing.enabled ? 'Public on Nostr' : 'Sharing off in Ostrify'}
        </p>
      </div>
      <Switch id={id} aria-describedby={`${id}-description`} checked={sharing.enabled} disabled={!user} className="data-[state=checked]:bg-emerald-600" onCheckedChange={value => {
        try {
          setClearResult(null);
          sharing.setEnabled(value);
          toast({ title: value ? 'Listening activity sharing enabled' : 'Sharing is off in Ostrify', description: value ? 'Your current track or video may be published publicly.' : 'Ostrify is attempting to publish a clearing update; this does not confirm that relays removed an earlier status.' });
        } catch (error) {
          toast({ title: 'Could not update listening privacy', description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
        }
      }} />
    </div>
    <p id={`${id}-description`} className="text-xs text-muted-foreground">{sharing.enabled && user ? 'Your current track or video can be seen by others.' : 'New listening statuses will not be published while sharing is off.'}</p>
    {!sharing.enabled && clearResult?.state === 'pending' && <p role="status" className="text-xs text-muted-foreground">Publishing a clearing update…</p>}
    {!sharing.enabled && clearResult?.state === 'published' && <p role="status" className="text-xs text-muted-foreground">A clearing update was accepted by the configured relay publisher. Other relays or clients may still retain older copies.</p>}
    {!sharing.enabled && clearResult?.state === 'failed' && <p role="alert" className="text-xs text-destructive">The clearing update failed. An earlier status may remain visible until it expires. {clearResult.message}</p>}
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer font-medium text-foreground">About listening privacy</summary>
      <p className="mt-2">Sharing is on by default and saved per account on this device. When enabled, your current track or video is a public Nostr status. Embedded videos are reported as open because playback and pauses cannot be reliably detected. Turning sharing off stops new statuses and attempts a clearing update; a failed update can leave an earlier status visible until it expires, and relays or clients may retain older copies.</p>
    </details>
  </div>;
}

function FriendsActivityContent({ close, user, followedPeople, mutualPeople, statuses }: { close: () => void; user: ReturnType<typeof useCurrentUser>["user"]; followedPeople: ReturnType<typeof useFollowedPeople>; mutualPeople: ReturnType<typeof useMutualPeople>; statuses: ReturnType<typeof useFriendStatuses> }) {
  const friendKeys = followedPeople.people.filter(pubkey => mutualPeople.data?.includes(pubkey));
  const statusByFriend = new Map((statuses.data ?? []).map(event => [event.pubkey, event.content]));

  return <ScrollArea type="always" className="min-h-0 flex-1 px-4 py-3">
        <ListeningSharingControl key={user?.pubkey ?? 'signed-out'} user={user} />
        {!user ? <div className="py-10 text-center"><Users className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Sign in to see your friends</p><p className="mt-1 text-sm text-muted-foreground">People you follow who also follow you on Ostrify will appear here.</p></div> : !followedPeople.hasReadRelays ? <div className="py-10 text-center"><Users className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">Friends unavailable</p><p className="mt-1 text-sm text-muted-foreground">Enable a read relay to load your friends list.</p></div> : followedPeople.isLoading || (followedPeople.people.length > 0 && mutualPeople.isLoading) ? <div className="space-y-2" aria-label="Checking mutual follows"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div> : followedPeople.isError && !followedPeople.data ? <div role="alert" className="rounded-lg border border-destructive/40 p-4 text-sm"><p>Could not load your friends: {followedPeople.error.message}</p><Button type="button" variant="link" className="mt-2 h-auto p-0" onClick={() => void followedPeople.refetch()}>Try again</Button></div> : mutualPeople.isError && !mutualPeople.data ? <div role="alert" className="rounded-lg border border-destructive/40 p-4 text-sm"><p>Could not check who follows you back.</p><Button type="button" variant="link" className="mt-2 h-auto p-0" onClick={() => void mutualPeople.refetch()}>Try again</Button></div> : <div className="space-y-2">
          {(followedPeople.isPartial || mutualPeople.isPartial || followedPeople.isError || mutualPeople.isError) && <p role="status" className="text-xs text-muted-foreground">Some follow lists could not be checked; mutual friends may be incomplete or out of date. <button type="button" className="underline" onClick={() => { void followedPeople.refetch(); if (followedPeople.people.length) void mutualPeople.refetch(); }}>Try again</button></p>}
          {!friendKeys.length ? <div className="py-10 text-center"><Users className="mx-auto size-10 text-muted-foreground" /><p className="mt-3 font-semibold">No mutual friends found</p><p className="mt-1 text-sm text-muted-foreground">People appear here when you follow each other on Ostrify.</p><Button asChild className="mt-4"><Link to="/friends" onClick={close}>Find friends</Link></Button></div> : <>
            <div className="mb-3 flex items-center justify-between text-sm"><span className="font-semibold">Mutual friends</span><Link to="/friends" onClick={close} className="text-primary hover:underline">Manage friends</Link></div>
            {friendKeys.map(pubkey => <FriendActivity key={pubkey} pubkey={pubkey} status={statusByFriend.get(pubkey)} close={close} />)}
            {statuses.isError && <p role="status" className="text-xs text-muted-foreground">Listening statuses are temporarily unavailable.</p>}
          </>}
        </div>}
      </ScrollArea>;
}

export function FriendsActivitySheet({ open, onToggle, liveFriendCount }: { open: boolean; onToggle: () => void; liveFriendCount: number }) {

  return <Button type="button" variant="ghost" size="icon" className={`relative rounded-full ${open ? 'bg-accent text-foreground' : ''}`} aria-label={open ? 'Close friends listening activity' : 'Friends listening activity'} aria-pressed={open} title="Friends activity" onClick={onToggle}>
    <Users className="size-5" />
    {liveFriendCount > 0 && <span className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">{liveFriendCount > 9 ? '9+' : liveFriendCount}</span>}
  </Button>;
}

export function FriendsActivityPanel({ open, onClose, user, followedPeople, mutualPeople, statuses }: { open: boolean; onClose: () => void; user: ReturnType<typeof useCurrentUser>["user"]; followedPeople: ReturnType<typeof useFollowedPeople>; mutualPeople: ReturnType<typeof useMutualPeople>; statuses: ReturnType<typeof useFriendStatuses> }) {
  return <section className="flex h-full min-w-0 flex-col overflow-hidden bg-card md:rounded-lg md:border md:border-border/70" aria-label="Friends listening activity">
    <SheetHeader className="shrink-0 border-b border-border/70 px-4 py-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold"><Users className="size-5 text-primary" /> Friends activity</h2>
          <p className="mt-1 text-sm text-muted-foreground">People who follow each other on Ostrify and their public listening status.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Close friends activity" onClick={onClose}><X className="size-4" /></Button>
        </div>
      </div>
    </SheetHeader>
    {open && <FriendsActivityContent close={onClose} user={user} followedPeople={followedPeople} mutualPeople={mutualPeople} statuses={statuses} />}
  </section>;
};
