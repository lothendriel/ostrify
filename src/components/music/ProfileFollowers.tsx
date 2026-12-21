import { useState } from 'react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { Users } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuthor } from '@/hooks/useAuthor';
import { useOstrifyFollowers } from '@/hooks/useOstrifyFollowers';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';

export function ProfilePersonCard({ pubkey, label = 'Profile' }: { pubkey: string; label?: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  const picture = sanitizeUrl(data?.metadata?.picture);
  return <Link to={`/${nip19.npubEncode(pubkey)}`} className="group block min-w-0 rounded-lg p-2 text-left transition-colors hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><span className="ostrify-avatar-ring block aspect-square w-full rounded-full shadow-lg motion-safe:transition-transform motion-safe:group-hover:scale-105"><span className="block size-full overflow-hidden rounded-full">{picture ? <img src={picture} alt={name} loading="lazy" decoding="async" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center rounded-full bg-gradient-to-br from-emerald-900 to-slate-800 text-2xl text-white"><Users className="size-8" /></span>}</span></span><span className="mt-3 block truncate text-sm font-medium">{name}</span><span className="mt-1 block text-xs text-muted-foreground">{label}</span></Link>;
}

// Inline retry buttons: look and behave like links, with a visible hover, focus, and busy state.
export const retryButtonClass = 'cursor-pointer font-medium text-foreground underline underline-offset-4 transition-colors hover:text-primary focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-wait disabled:opacity-60';

export function ProfileFollowers({ pubkey }: { pubkey: string }) {
  const [showAll, setShowAll] = useState(false);
  const followers = useOstrifyFollowers(pubkey);
  const pubkeys = followers.data?.pubkeys ?? [];
  // Header row: title on the left, See all on the right, like the other profile sections.
  const canToggle = !followers.isLoading && !followers.isError && pubkeys.length > 6;
  const header = <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-bold tracking-tight sm:text-2xl">Followers</h2>{canToggle && <button type="button" aria-expanded={showAll} aria-controls="public-followers-list" onClick={() => setShowAll(value => !value)} className="shrink-0 text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">{showAll ? 'Show less' : 'See all'}</button>}</div>;
  const section = (children: React.ReactNode) => <section className="space-y-4 border-t border-border/80 py-5">{header}{children}</section>;
  if (!followers.readRelays.length) return section(<p role="status" className="text-sm text-muted-foreground">Enable a read relay in Settings to check followers.</p>);
  if (followers.isLoading) return section(<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="aspect-square w-full rounded-full" />)}</div>);
  if (followers.isError) return section(<p role="status" className="text-sm text-muted-foreground">Followers aren’t available from your relays right now. <button type="button" className={retryButtonClass} disabled={followers.isFetching} onClick={() => void followers.refetch()}>{followers.isFetching ? 'Checking…' : 'Try again'}</button></p>);
  return section(<div className="space-y-3">
    {(followers.data?.failedRelays.length || followers.data?.unconfirmed) ? <p role="status" className="text-sm text-muted-foreground">Some relays or current follow lists could not be checked; followers may be incomplete or out of date. <button type="button" className={retryButtonClass} disabled={followers.isFetching} onClick={() => void followers.refetch()}>{followers.isFetching ? 'Checking…' : 'Try again'}</button></p> : null}
    {!followers.data?.pubkeys.length ? <p className="text-sm text-muted-foreground">No Ostrify followers found in the relay responses received.</p> : <div id="public-followers-list" className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">{(showAll ? pubkeys : pubkeys.slice(0, 6)).map(follower => <ProfilePersonCard key={follower} pubkey={follower} />)}</div>}
  </div>);
}
