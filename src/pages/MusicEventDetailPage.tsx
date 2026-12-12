import { useReturnPath } from "@/lib/returnPath";
import { useQueries } from "@tanstack/react-query";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { nip19, verifyEvent } from "nostr-tools";
import { Link, useLocation } from "react-router-dom";
import { ArrowLeft, CalendarDays, ExternalLink, MapPin, Music2, UserRound } from "lucide-react";
import { useAuthor } from "@/hooks/useAuthor";
import { useAppContext } from "@/hooks/useAppContext";
import { calendarIdentifier, calendarTagValue } from "@/hooks/useMusicNews";
import { normalizeRelayAddress } from "@/lib/appRelays";
import { genUserName, sanitizeUrl } from "@/lib/sanitize";
import { Button } from "@/components/ui/button";
import { QuoteNostrEventButton } from "@/components/music/QuoteNostrEventButton";
import { Skeleton } from "@/components/ui/skeleton";

type Address = { kind: number; pubkey: string; identifier: string; relays?: string[] };
type RelayResult = { events: NostrEvent[]; complete: boolean };

function matches(event: NostrEvent, address: Address): boolean {
  return event.kind === address.kind && event.pubkey === address.pubkey && calendarIdentifier(event) === address.identifier;
}

function savedEvent(value: unknown, address: Address): NostrEvent | undefined {
  if (!value || typeof value !== "object" || !("calendarEvent" in value)) return undefined;
  const event = value.calendarEvent;
  if (!event || typeof event !== "object") return undefined;
  try {
    const candidate = event as NostrEvent;
    return matches(candidate, address) && verifyEvent(candidate) ? candidate : undefined;
  } catch { return undefined; }
}

function dateLabel(value: string | undefined, allDay: boolean, end = false): string | undefined {
  if (!value) return undefined;
  if (allDay) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const date = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return undefined;
    if (end) date.setUTCDate(date.getUTCDate() - 1);
    return date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  if (!/^\d+$/.test(value)) return undefined;
  const date = new Date(Number(value) * 1000);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : undefined;
}

function TextWithLinks({ text }: { text: string }) {
  const pieces = text.split(/(https:\/\/[^\s<>"']+)/g);
  return <p className="whitespace-pre-wrap break-words leading-7" dir="auto">{pieces.map((part, index) => {
    const trimmed = part.replace(/[.,!?;:]+$/, "");
    const url = sanitizeUrl(trimmed);
    return url && part.startsWith("https://") ? <span key={index}><a href={url} target="_blank" rel="noopener noreferrer" className="text-primary underline break-all">{trimmed}</a>{part.slice(trimmed.length)}</span> : part;
  })}</p>;
}

function Participant({ pubkey, role }: { pubkey: string; role?: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || genUserName(pubkey);
  return <li><Link className="font-medium text-primary hover:underline break-words" to={`/${nip19.npubEncode(pubkey)}`}>{name}</Link>{role && <span className="text-muted-foreground"> · {role}</span>}</li>;
}

export default function MusicEventDetailPage({ address }: { address: Address }) {
  const returnPath = useReturnPath("/music-news#music-events");
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const location = useLocation();
  const initial = savedEvent(location.state, address);
  const excluded = new Set(config.excludedUserRelays.read.map(normalizeRelayAddress));
  // Relay hints are untrusted; only use the user's configured read or write relays.
  const relays = [...new Set(config.relayMetadata.relays.filter(relay => (relay.read || relay.write) && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url))].sort();
  const hinted = new Set((address.relays ?? []).map(normalizeRelayAddress));
  relays.sort((a, b) => Number(hinted.has(normalizeRelayAddress(b))) - Number(hinted.has(normalizeRelayAddress(a))) || a.localeCompare(b));
  const queries = useQueries({ queries: relays.map(relay => ({
    queryKey: ["nostr", "calendar-detail", address.kind, address.pubkey, address.identifier, relay],
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<RelayResult> => {
      const events: NostrEvent[] = [];
      let complete = false;
      try {
        for await (const message of nostr.relay(relay).req([{ kinds: [address.kind], authors: [address.pubkey], "#d": [address.identifier], limit: 20 }], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })) {
          if (message[0] === "EVENT" && matches(message[2], address) && verifyEvent(message[2])) events.push(message[2]);
          if (message[0] === "EOSE") { complete = true; break; }
        }
      } catch { /* A relay may still have returned usable events before timing out. */ }
      if (signal.aborted) throw signal.reason;
      return { events, complete };
    },
  })) });
  const candidates = [...(initial ? [initial] : []), ...queries.flatMap(query => query.data?.events ?? [])];
  const event = candidates.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
  const loading = queries.some(query => query.isFetching);
  const incomplete = queries.filter(query => query.isError || (query.data && !query.data.complete)).length;
  const author = useAuthor(address.pubkey);
  const authorName = author.data?.metadata?.display_name || author.data?.metadata?.name || genUserName(address.pubkey);
  const allDay = address.kind === 31922;
  const title = event && (calendarTagValue(event, "title") || calendarTagValue(event, "name")) || "Music event";
  const summary = event && calendarTagValue(event, "summary");
  const start = event && dateLabel(calendarTagValue(event, "start"), allDay);
  const end = event && dateLabel(calendarTagValue(event, "end"), allDay, true);
  const image = event && sanitizeUrl(calendarTagValue(event, "image"));
  const locations = event?.tags.flatMap(([name, value]) => name === "location" && value?.trim() ? [value.trim()] : []) ?? [];
  const links = [...new Set(event?.tags.flatMap(([name, value]) => name === "r" && sanitizeUrl(value) ? [sanitizeUrl(value)!] : []) ?? [])];
  const tags = [...new Set(event?.tags.flatMap(([name, value]) => name === "t" && value?.trim() ? [value.trim()] : []) ?? [])];
  const people = event?.tags.flatMap(([name, pubkey, , role]) => name === "p" && /^[0-9a-f]{64}$/.test(pubkey ?? "") ? [{ pubkey, role }] : []).slice(0, 30) ?? [];

  return <main className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
    <Link to={returnPath} className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"><ArrowLeft className="size-4" aria-hidden="true" />Back to music events</Link>
    {!event && loading ? <div className="space-y-4 rounded-xl border bg-card p-6" aria-label="Loading event details"><Skeleton className="h-4 w-32" /><Skeleton className="h-10 w-3/4" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-28 w-full" /></div> : !event ? <div className="space-y-4 rounded-xl border border-dashed bg-card p-6"><h1 className="text-2xl font-bold">Event unavailable</h1><p className="text-sm text-muted-foreground">{relays.length ? "The event could not be found on your available configured relays. It may have been removed, or relays may be unavailable." : "No configured relays are available to look up this event."}</p><div className="flex flex-wrap gap-3"><Button variant="outline" onClick={() => queries.forEach(query => void query.refetch())} disabled={!relays.length || loading}>Try again</Button><Button variant="outline" asChild><Link to="/settings?tab=relays">Relay settings</Link></Button></div></div> : <article className="overflow-hidden rounded-xl border bg-card shadow-sm">
      {image && <img src={image} alt="" referrerPolicy="no-referrer" className="max-h-96 w-full object-contain bg-secondary" />}
      <div className="space-y-7 p-5 sm:p-8">
        <header className="space-y-3"><p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-primary"><Music2 className="size-4" aria-hidden="true" />Music event</p><h1 className="break-words text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>{summary && <p className="break-words text-muted-foreground">{summary}</p>}<p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><UserRound className="size-4" aria-hidden="true" />Listed by <Link className="font-medium text-primary hover:underline" to={`/${nip19.npubEncode(address.pubkey)}`}>{authorName}</Link></p></header>
        <div className="grid gap-3 sm:grid-cols-2"><section className="flex gap-3 rounded-lg border bg-background/50 p-4"><CalendarDays className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" /><div className="space-y-1"><h2 className="font-semibold">When</h2><p className="text-sm">{start || "Date unavailable"}{allDay ? " · All day" : start ? " · Your local time" : ""}</p>{end && end !== start && <p className="text-sm text-muted-foreground">{allDay ? "Through" : "Ends"} {end}</p>}</div></section>{locations.length > 0 && <section className="flex gap-3 rounded-lg border bg-background/50 p-4"><MapPin className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" /><div className="min-w-0 space-y-1"><h2 className="font-semibold">Where</h2>{locations.map((place, index) => <TextWithLinks key={index} text={place} />)}</div></section>}</div>
        {event.content.trim() && <section className="space-y-3"><h2 className="text-xl font-semibold">About this event</h2><TextWithLinks text={event.content} /></section>}
        {links.length > 0 && <section className="space-y-3"><h2 className="text-xl font-semibold">Event links</h2><ul className="space-y-2">{links.map(link => <li key={link}><a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all text-primary hover:underline">{link}<ExternalLink className="size-4 shrink-0" aria-hidden="true" /></a></li>)}</ul></section>}
        {people.length > 0 && <section className="space-y-3"><h2 className="text-xl font-semibold">Participants</h2><ul className="space-y-2 text-sm">{people.map(({ pubkey, role }, index) => <Participant key={`${pubkey}:${index}`} pubkey={pubkey} role={role} />)}</ul></section>}
        {tags.length > 0 && <div className="flex flex-wrap gap-2" aria-label="Event hashtags">{tags.map(tag => <span key={tag} className="rounded-full border bg-background/50 px-3 py-1 text-xs text-muted-foreground">#{tag}</span>)}</div>}
        <div className="flex flex-wrap gap-3 border-t pt-4"><QuoteNostrEventButton event={event} title={title} pageType="music event" /></div>
        <p className="text-xs text-muted-foreground" aria-live="polite">{loading ? "Checking configured relays for updates…" : incomplete ? "Some relays did not finish checking; event details may be outdated." : queries.some(query => query.data?.events.length) ? "Event loaded from configured relays. Relay copies may differ." : "Showing previously available event details; relays did not return a copy."} {!loading && relays.length > 0 && <button className="font-medium text-primary hover:underline" type="button" onClick={() => queries.forEach(query => void query.refetch())}>Refresh</button>}</p>
      </div>
    </article>}
  </main>;
}
