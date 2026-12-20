import { HostRoomSharing, HostSharingBanner } from "@/components/music/HostRoomSharing";
import { MemberFollowingBanner, MemberRoomFollowing } from "@/components/music/MemberRoomFollowing";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ChevronLeft, ChevronRight, Home, Maximize, Minimize, Menu, Play, RefreshCw, MessageCircle, Reply, Send, SmilePlus, X } from "lucide-react";
import { useNostr } from '@nostrify/react';
import { nip19, verifyEvent } from 'nostr-tools';
import { useAuthor } from '@/hooks/useAuthor';
import { matchMention, useMentionSearch, type MentionCandidate } from '@/hooks/useMentionSearch';
import { MentionPicker } from '@/components/music/MentionPicker';
import { useQuery } from '@tanstack/react-query';
import { NSchema, type NostrEvent } from '@nostrify/nostrify';
import { isNewerReplaceableEvent } from '@/lib/libraryQuery';
import { normalizeRelayAddress } from '@/lib/appRelays';
import { newestEventForCoordinate } from '@/lib/libraryQuery';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Textarea } from '@/components/ui/textarea';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PlayerZapButton } from './PlayerZapButton';
import { usePreviousLocation } from "@/lib/navigationHistoryContext";
import { Sheet, SheetContent, SheetTrigger, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { LoginArea } from "@/components/auth/LoginArea";
import { Sidebar } from "./Sidebar";
import { PlayerBar } from "./PlayerBar";
import { NowPlaying } from "./NowPlaying";
import { QueuePanel } from "./QueuePanel";
import { FriendsActivityPanel, FriendsActivitySheet } from "./FriendsActivitySheet";
import { NotificationsBell, NotificationsPanel } from "./NotificationsBell";
import { GlobalSearch } from "./GlobalSearch";
import { useTunestrPlayer } from "@/lib/tunestrPlayerContext";
import { parseTunestrStreamEvent } from "@/hooks/useTunestrStreams";
import { useIsMobile } from '@/hooks/useIsMobile';
import { useToast } from '@/hooks/useToast';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useFollowedPeople, useMutualPeople } from '@/hooks/useFollowedPeople';
import { useFriendStatuses } from '@/hooks/useFriendLibrary';
import { useQueryClient } from '@tanstack/react-query';
import { HomeSessionProvider } from '@/contexts/HomeSessionContext';
import { RoomMeshHost } from '@/contexts/RoomMeshHost';
import { CHAT_COORDINATE, CHAT_OWNER } from '@/lib/chat';
import { useChatUnread } from '@/hooks/useChatUnread';
import { useChatRelays } from '@/hooks/useChatRelays';
import { useChatModeration } from '@/hooks/useChatModeration';
import type { HiddenMessage } from '@/lib/chatModeration';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

/** Unread chat count badge, shown on the chat button while the panel is closed. */
function ChatUnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return <span className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground" aria-hidden="true">{count > 9 ? '9+' : count}</span>;
}

const CHAT_LIMIT = 100;
const CHAT_RECIPIENT_RELAY_LIMIT = 5;
// Client-side send limits. Relays and other clients are not bound by these.
const CHAT_MIN_INTERVAL_MS = 3_000;
const CHAT_WINDOW_MS = 60_000;
const CHAT_WINDOW_MAX = 10;
const CHAT_SENDS_KEEP = 50;

function chatSendsKey(pubkey: string): string {
  return `ostrify-chat-sends:${pubkey}`;
}

/** Timestamps (ms) of this account's recent chat messages, stored on this device. */
function readChatSends(pubkey: string): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(chatSendsKey(pubkey)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((time): time is number => typeof time === 'number' && Number.isFinite(time)).sort((a, b) => a - b) : [];
  } catch {
    return [];
  }
}

function recordChatSend(pubkey: string, time: number): void {
  try {
    localStorage.setItem(chatSendsKey(pubkey), JSON.stringify([...readChatSends(pubkey), time].slice(-CHAT_SENDS_KEEP)));
  } catch { /* Storage can be unavailable; the limit then applies only within this page. */ }
}

/** Milliseconds until another message may be sent; 0 means send now. */
function chatSendWaitMs(sends: number[], now: number): number {
  const recent = sends.filter(time => now - time < CHAT_WINDOW_MS);
  const last = recent.at(-1);
  const pauseWait = last === undefined ? 0 : CHAT_MIN_INTERVAL_MS - (now - last);
  // Once the window is full, the oldest message in it must age out before the next send.
  const windowWait = recent.length >= CHAT_WINDOW_MAX ? CHAT_WINDOW_MS - (now - recent[recent.length - CHAT_WINDOW_MAX]) : 0;
  return Math.max(0, pauseWait, windowWait);
}

function chatSafeRelay(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const relay = new URL(value);
    return relay.protocol === 'wss:' && !relay.username && !relay.password ? relay.href : undefined;
  } catch {
    return undefined;
  }
}

/** Read a replied-to user's NIP-65 read relays, skipping chat relays and capping the extra fan-out. */
async function chatRecipientReadRelays(nostr: ReturnType<typeof useNostr>['nostr'], pubkey: string, chatRelays: string[]): Promise<string[]> {
  try {
    const events = await nostr.query([{ kinds: [10002], authors: [pubkey], limit: 10 }], { signal: AbortSignal.timeout(5000) });
    const newest = newestEventForCoordinate(events, pubkey, 10002);
    const known = new Set(chatRelays.map(normalizeRelayAddress));
    const urls: string[] = [];
    for (const tag of newest?.tags ?? []) {
      if (tag[0] !== 'r' || tag[2] === 'write') continue;
      const relay = chatSafeRelay(tag[1]);
      if (!relay || known.has(normalizeRelayAddress(relay)) || urls.includes(relay)) continue;
      urls.push(relay);
    }
    return urls.slice(0, CHAT_RECIPIENT_RELAY_LIMIT);
  } catch {
    // Without a relay list, the reply goes only to the chat relays.
    return [];
  }
}
const PUBLIC_OSTRIFY_ORIGIN = 'https://ostrify.studio314.us';
const OSTRIFY_LINK_ORIGINS = new Set([PUBLIC_OSTRIFY_ORIGIN]);
const SHORT_AUDIO_PATH = /^\/s\/(?:[A-Za-z0-9_-]{12}|[A-Za-z0-9_-]{22})$/;

/** Only route known, shareable pages from trusted Ostrify origins within the app. */
function chatOstrifyLink(href: string): { path: string; short: boolean } | undefined {
  const safe = sanitizeUrl(href);
  if (!safe) return undefined;
  const url = new URL(safe);
  if (!OSTRIFY_LINK_ORIGINS.has(url.origin) && url.origin !== window.location.origin) return undefined;
  const path = url.pathname;
  const short = SHORT_AUDIO_PATH.test(path) && !url.search && !url.hash;
  if (short) return url.origin === PUBLIC_OSTRIFY_ORIGIN ? { path, short: true } : undefined;
  const staticPages = new Set(['/', '/audio', '/listen', '/music-news', '/radio', '/search', '/podcasts', '/podcasts/episodes', '/podcasts/fountain/shows', '/podcasts/fountain/episodes', '/podcasts/nostr/shows', '/podcasts/nostr/episodes', '/audiobooks', '/music', '/tuniverse/search', '/music/publishers', '/music/albums', '/music/playlists', '/wavlake', '/wavlake/top-artists', '/wavlake/top-albums']);
  const dynamicPage = /^\/category\/[^/]+(?:\/(?:publishers|albums))?\/?$/.test(path)
    || /^\/(?:playlist|ostrify-playlist|podcasts\/show|podcasts\/fountain|audiobooks|friends)\/[^/]+\/?$/.test(path)
    || /^\/audiobooks\/gutenberg\/[^/]+\/?$/.test(path)
    || /^\/artist\/[^/]+(?:\/album)?\/?$/.test(path)
    || /^\/tuniverse\/artist\/[1-9]\d{0,11}\/?$/.test(path)
    || /^\/wavlake\/[^/]+\/[^/]+\/?$/.test(path);
  let profile = false;
  if (/^\/(?:npub1|nprofile1)[a-z0-9]+$/i.test(path)) {
    try { const decoded = nip19.decode(path.slice(1)); profile = decoded.type === 'npub' || decoded.type === 'nprofile'; } catch { /* Invalid profile links remain external. */ }
  }
  if (!staticPages.has(path) && !staticPages.has(path.replace(/\/$/, '')) && !dynamicPage && !profile) return undefined;
  return { path: `${path}${url.search}${url.hash}`, short: false };
}

type ChatUser = NonNullable<ReturnType<typeof useCurrentUser>['user']>;
const CHAT_REACTIONS = [
  { emoji: '❤️', name: 'Heart' },
  { emoji: '😂', name: 'Laugh' },
  { emoji: '😢', name: 'Cry' },
  { emoji: '🚀', name: 'Rocket' },
  { emoji: '👍', name: 'Thumbs up' },
] as const;

function ChatImage({ href, label }: { href: string; label: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:no-underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">{label}<span className="sr-only"> (image failed to load; opens in a new tab)</span></a>;
  }

  return <a href={href} target="_blank" rel="noopener noreferrer" className="my-1 inline-block max-w-full align-middle focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current" aria-label="Open shared image in a new tab">
    <img src={href} alt="Image shared in chat" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} className="max-h-80 max-w-full rounded-lg object-contain" />
  </a>;
}

/** A `nostr:` NIP-19 reference, e.g. `nostr:npub1…` or `nostr:note1…`. Bech32 has no punctuation, so the match stops at the first non-bech32 character. */
const NOSTR_URI = /nostr:((?:npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]+)/gi;

/** Inline chat mention for a `nostr:` profile: shows the person's name and links to their Ostrify profile. */
function ChatProfileMention({ pubkey, bech32, fallback }: { pubkey: string; bech32: string; fallback: string }) {
  const author = useAuthor(pubkey);
  const name = author.data?.metadata?.display_name || author.data?.metadata?.name;
  return <a href={`/${bech32}`} className="font-semibold underline underline-offset-2 hover:no-underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">@{name || fallback}</a>;
}

/** Notes and events open on njump, which shows replies and context that Ostrify doesn't. */
const NJUMP_ORIGIN = 'https://njump.me';
function njumpUrl(bech32: string): string {
  return `${NJUMP_ORIGIN}/${bech32}`;
}

/** A note or event referenced in chat, shown as a quote card with its author and text. Falls back to a link if it can't be loaded. */
function ChatNoteQuote({ eventId, bech32 }: { eventId: string; bech32: string }) {
  const { nostr } = useNostr();
  const query = useQuery({
    queryKey: ['chat-note-quote', eventId],
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const events = await nostr.query([{ ids: [eventId], limit: 1 }], { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      return events[0] ?? null;
    },
  });
  const event = query.data;
  const author = useAuthor(event?.pubkey);
  const name = author.data?.metadata?.display_name || author.data?.metadata?.name || (event ? genUserName(event.pubkey) : '');
  // A bare note1 carries no author or relay hints, so njump may not find it. Once the event is loaded,
  // link with an nevent that includes its author and kind, the same way the audio detail page does.
  const link = njumpUrl(event ? nip19.neventEncode({ id: event.id, author: event.pubkey, kind: event.kind }) : bech32);
  const linkClass = "underline underline-offset-2 hover:no-underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current";

  if (query.isError || (query.isFetched && !event)) {
    return <a href={link} target="_blank" rel="noopener noreferrer" className={linkClass}>{`${bech32.slice(0, 12)}…`}<span className="sr-only"> (opens in a new tab)</span></a>;
  }
  if (!event) {
    return <span className="inline-block max-w-full rounded-md border-l-2 border-primary/60 bg-background/60 px-2 py-1 text-xs italic opacity-80" role="status">Loading quoted note…</span>;
  }
  return <a href={link} target="_blank" rel="noopener noreferrer" className="my-1 block min-w-0 rounded-md border-l-2 border-primary/60 bg-background/60 px-2 py-1.5 text-xs no-underline hover:bg-background/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">
    <span className="block truncate font-semibold">{name}</span>
    <span className="mt-0.5 block whitespace-pre-wrap opacity-80 [overflow-wrap:anywhere]">{truncateQuote(event.content) || 'Note'}</span>
  </a>;
}

/** An addressable event (naddr) shown as a preview card: its title and summary, linked to njump. */
function ChatAddressQuote({ kind, pubkey, identifier, relays, bech32 }: { kind: number; pubkey: string; identifier: string; relays: string[]; bech32: string }) {
  const { nostr } = useNostr();
  const { openStream } = useTunestrPlayer();
  const query = useQuery({
    queryKey: ['chat-address-quote', kind, pubkey, identifier],
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const filter = { kinds: [kind], authors: [pubkey], '#d': [identifier], limit: 1 };
      const events = await nostr.query([filter], { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), relays: relays.length ? relays : undefined });
      return events[0] ?? null;
    },
  });
  const event = query.data;
  const author = useAuthor(pubkey);
  const authorName = author.data?.metadata?.display_name || author.data?.metadata?.name || genUserName(pubkey);
  const title = event?.tags.find(([name]) => name === 'title')?.[1] || event?.tags.find(([name]) => name === 'name')?.[1] || '';
  const summary = event?.tags.find(([name]) => name === 'summary')?.[1] || event?.tags.find(([name]) => name === 'description')?.[1] || event?.content || '';
  // Any live stream tagged as music opens in Ostrify's video player.
  const stream = event && event.kind === 30311 ? parseTunestrStreamEvent(event) : null;
  const playableLive = !!stream?.isLive;
  // The link always opens the exact addressable event on njump, even when the card can't load it.
  const link = njumpUrl(nip19.naddrEncode({ kind, pubkey, identifier, relays }));
  const linkClass = "underline underline-offset-2 hover:no-underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current";
  const njumpLink = <a href={link} target="_blank" rel="noopener noreferrer" className={`mt-1 inline-block text-xs font-medium ${linkClass}`}>Open in Njump<span className="sr-only"> (opens in a new tab)</span></a>;

  if (!event && (query.isError || query.isFetched)) {
    return <a href={link} target="_blank" rel="noopener noreferrer" className={linkClass}>{`${bech32.slice(0, 12)}…`}<span className="sr-only"> (opens in a new tab)</span></a>;
  }
  if (!event) {
    return <span className="inline-block max-w-full rounded-md border-l-2 border-primary/60 bg-background/60 px-2 py-1 text-xs italic opacity-80" role="status">Loading preview…</span>;
  }
  return <div className="my-1 block min-w-0 rounded-md border-l-2 border-primary/60 bg-background/60 px-2 py-1.5 text-xs">
    <span className="block truncate font-semibold">{title || `Nostr ${kind === 30311 ? 'live event' : `kind ${kind}`}`}</span>
    <span className="block truncate text-muted-foreground">{authorName}</span>
    {summary && <span className="mt-0.5 block whitespace-pre-wrap opacity-80 [overflow-wrap:anywhere]">{truncateQuote(summary)}</span>}
    {playableLive && stream && <Button type="button" size="sm" className="mt-2 h-7 rounded-full px-3 text-xs" onClick={() => openStream(stream)}><Play className="size-3 fill-current" /> Watch live</Button>}
    <div>{njumpLink}</div>
  </div>;
}

/** Turns a `nostr:` NIP-19 reference into an Ostrify link or quote card. Returns `null` for anything that doesn't decode. */
function renderNostrReference(key: string, bech32: string): React.ReactNode | null {
  let decoded: ReturnType<typeof nip19.decode>;
  try { decoded = nip19.decode(bech32); } catch { return null; }
  const shortLabel = `${bech32.slice(0, 12)}…`;
  const linkClass = "underline underline-offset-2 hover:no-underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current";
  if (decoded.type === 'npub' || decoded.type === 'nprofile') {
    const pubkey = decoded.type === 'npub' ? decoded.data : decoded.data.pubkey;
    return <ChatProfileMention key={key} pubkey={pubkey} bech32={bech32} fallback={shortLabel} />;
  }
  if (decoded.type === 'note') {
    return <ChatNoteQuote key={key} eventId={decoded.data} bech32={bech32} />;
  }
  if (decoded.type === 'nevent') {
    return <ChatNoteQuote key={key} eventId={decoded.data.id} bech32={bech32} />;
  }
  if (decoded.type === 'naddr') {
    const { kind, pubkey, identifier, relays } = decoded.data;
    return <ChatAddressQuote key={key} kind={kind} pubkey={pubkey} identifier={identifier} relays={relays ?? []} bech32={bech32} />;
  }
  return <a key={key} href={njumpUrl(bech32)} target="_blank" rel="noopener noreferrer" className={linkClass}>{shortLabel}<span className="sr-only"> (opens in a new tab)</span></a>;
}

function ChatText({ content, onOpenLink }: { content: string; onOpenLink: (link: { path: string; short: boolean }, href: string) => void }) {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  // Tracks and nostr: references are matched in one pass, so they render in the order they appear in the message.
  const nostrMatches = [...content.matchAll(NOSTR_URI)].filter(match => match.index !== undefined);
  let nostrIndex = 0;
  for (const match of content.matchAll(/https:\/\/[^\s<>"']+/gi)) {
    // Emit any nostr: references that start before this URL.
    while (nostrIndex < nostrMatches.length && nostrMatches[nostrIndex].index! < match.index!) {
      const nostrMatch = nostrMatches[nostrIndex++];
      const node = renderNostrReference(`nostr-${nostrMatch.index}`, nostrMatch[1]);
      if (!node) continue;
      parts.push(content.slice(cursor, nostrMatch.index));
      parts.push(node);
      cursor = nostrMatch.index! + nostrMatch[0].length;
    }
    let candidate = match[0];
    // Keep sentence punctuation and unmatched closing brackets outside the link.
    while (candidate) {
      const last = candidate.at(-1);
      if (last && /[.,!?;:]/.test(last)) candidate = candidate.slice(0, -1);
      else if (last && (last === ')' || last === ']' || last === '}')) {
        const open = last === ')' ? '(' : last === ']' ? '[' : '{';
        if (candidate.split(last).length > candidate.split(open).length) candidate = candidate.slice(0, -1);
        else break;
      } else break;
    }
    const href = sanitizeUrl(candidate);
    if (!href) continue;
    parts.push(content.slice(cursor, match.index));
    const isImage = /\.(?:jpe?g|png|gif|webp|avif|bmp)$/i.test(new URL(href).pathname);
    const internal = isImage ? undefined : chatOstrifyLink(href);
    parts.push(isImage
      ? <ChatImage key={`${match.index}-${href}`} href={href} label={candidate} />
      : <a key={match.index} href={href} target={internal ? undefined : '_blank'} rel="noopener noreferrer" onClick={internal ? event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpenLink(internal, href);
      } : undefined} className="underline underline-offset-2 hover:no-underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">{candidate}{!internal && <span className="sr-only"> (opens in a new tab)</span>}</a>);
    cursor = match.index + candidate.length;
  }
  // Emit nostr: references after the last URL, and skip any that a URL already consumed.
  for (; nostrIndex < nostrMatches.length; nostrIndex++) {
    const nostrMatch = nostrMatches[nostrIndex];
    if (nostrMatch.index! < cursor) continue;
    const node = renderNostrReference(`nostr-${nostrMatch.index}`, nostrMatch[1]);
    if (!node) continue;
    parts.push(content.slice(cursor, nostrMatch.index));
    parts.push(node);
    cursor = nostrMatch.index! + nostrMatch[0].length;
  }
  parts.push(content.slice(cursor));
  return <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{parts}</div>;
}

/** Quote shown above a reply. `null` means the parent is not loaded in this chat view. */
type ChatQuote = { name: string; text: string } | null;
const CHAT_QUOTE_LENGTH = 140;

/** Curated set for the chat composer. Plain Unicode, so no emoji library or external assets are needed. */
const CHAT_EMOJI = [
  '😀', '😂', '🥹', '😍', '😎', '🤔', '😮', '😢',
  '😡', '🙏', '👍', '👎', '👏', '🙌', '🤝', '🔥',
  '❤️', '💜', '🎵', '🎶', '🎧', '🎤', '🎸', '🥁',
  '🎉', '✨', '💯', '⚡', '🚀', '🌙', '☕', '🍕',
  '₿', '🤙', '👀', '🤣', '😅', '🥳', '🤯', '🫡',
] as const;

function truncateQuote(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > CHAT_QUOTE_LENGTH ? `${chars.slice(0, CHAT_QUOTE_LENGTH).join('')}…` : flat;
}

function ChatMessage({ message, name, picture, own, reactions, userPubkey, onReact, onReply, onOpenLink, pending, chatRelays, quote, hidden, moderator }: { message: NostrEvent; name?: string; picture?: string; own: boolean; reactions: NostrEvent[]; userPubkey: string; onReact: (message: NostrEvent, emoji: string) => void; onReply: (message: NostrEvent) => void; onOpenLink: (link: { path: string; short: boolean }, href: string) => void; pending: boolean; chatRelays: string[]; quote?: ChatQuote; hidden?: HiddenMessage; moderator?: { canModerate: boolean; moderating: boolean; onHide: (message: NostrEvent) => void; onRestore: (message: NostrEvent) => void } }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const date = new Date(message.created_at * 1000);
  const validDate = Number.isFinite(date.getTime());
  const displayName = name || genUserName(message.pubkey);
  return <article className={`flex min-w-0 items-end gap-2 ${own ? 'flex-row-reverse' : ''} ${hidden ? 'opacity-70' : ''}`}>
    {hidden && <span className="sr-only">Hidden by a moderator.</span>}
    <Avatar className="size-8 shrink-0 border border-border/70">
      <AvatarImage src={picture} alt="" />
      <AvatarFallback className="bg-brand-surface text-xs font-semibold text-foreground">{displayName.slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
    <div className={`min-w-0 max-w-[82%] ${own ? 'items-end' : 'items-start'} flex flex-col gap-1`}>
      <div className={`flex max-w-full items-baseline gap-2 px-1 ${own ? 'flex-row-reverse' : ''}`}>
        <span className="truncate text-xs font-semibold text-foreground">{own ? 'You' : displayName}</span>
        {validDate && <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={date.toISOString()}>{date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>}
      </div>
      <div className={`max-w-full rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${own ? 'rounded-br-sm bg-primary text-primary-foreground' : 'rounded-bl-sm border border-border/70 bg-secondary text-secondary-foreground'}`}>
        {quote !== undefined && <div className={`mb-2 min-w-0 rounded-md border-l-2 px-2 py-1 text-xs ${own ? 'border-primary-foreground/60 bg-primary-foreground/10' : 'border-primary/60 bg-background/60'}`}>
          {quote ? <>
            <p className="truncate font-semibold">Replying to {quote.name}</p>
            <p className="whitespace-pre-wrap opacity-80 [overflow-wrap:anywhere]">{quote.text}</p>
          </> : <p className="italic opacity-80">Original message unavailable</p>}
        </div>}
        <ChatText content={message.content} onOpenLink={onOpenLink} />
      </div>
      {hidden && moderator?.canModerate && <p className="max-w-full px-1 text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
        Hidden by a moderator{hidden.reason ? `: ${hidden.reason}` : ''}
      </p>}
      <div className={`flex max-w-full flex-wrap items-center gap-1 ${own ? 'justify-end' : ''}`}>
        {CHAT_REACTIONS.map(({ emoji, name: reactionName }) => {
          const matching = reactions.filter(reaction => reaction.content === emoji);
          const count = new Set(matching.map(reaction => reaction.pubkey)).size;
          const reacted = matching.some(reaction => reaction.pubkey === userPubkey);
          return count > 0 ? <button key={emoji} type="button" disabled={pending || reacted} aria-label={`${reactionName}: ${count} ${count === 1 ? 'reaction' : 'reactions'}${reacted ? ', you reacted' : ', react'}`} className={`rounded-full border px-1.5 py-0.5 text-[10px] leading-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${reacted ? 'border-primary bg-primary/10' : 'border-border bg-secondary hover:bg-accent'}`} onClick={() => onReact(message, emoji)}>{emoji} {count}</button> : null;
        })}
        <Button type="button" variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground" aria-label={`Reply to ${own ? 'your' : displayName + "'s"} message`} onClick={() => onReply(message)}><Reply className="size-3" /></Button>
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-8 rounded-full text-muted-foreground" aria-label={`React to ${own ? 'your' : displayName + "'s"} message`}><SmilePlus className="size-3" /></Button></PopoverTrigger>
          <PopoverContent align={own ? 'end' : 'start'} className="w-auto p-1" aria-label="Choose a reaction"><div className="flex gap-1">{CHAT_REACTIONS.map(({ emoji, name: reactionName }) => {
            const reacted = reactions.some(reaction => reaction.content === emoji && reaction.pubkey === userPubkey);
            return <Button key={emoji} type="button" variant="ghost" size="icon" className="size-9 text-lg" aria-label={reacted ? `${reactionName}, already reacted` : `React with ${reactionName}`} disabled={pending || reacted} onClick={() => { setPickerOpen(false); onReact(message, emoji); }}>{emoji}</Button>;
          })}</div></PopoverContent>
        </Popover>
        {moderator?.canModerate && (hidden
          ? <Button type="button" variant="ghost" size="sm" className="h-8 rounded-full px-2 text-xs" disabled={moderator.moderating} onClick={() => moderator.onRestore(message)}>Restore</Button>
          : <Button type="button" variant="ghost" size="sm" className="h-8 rounded-full px-2 text-xs text-destructive" disabled={moderator.moderating} onClick={() => moderator.onHide(message)}>Hide</Button>)}
        {!own && <PlayerZapButton chatEvent={message} chatRelays={chatRelays} iconClassName="size-3" />}
      </div>
    </div>
  </article>;
}

function CommunityChatPanel({ user, onClose, onNavigate, open }: { user: ChatUser; onClose: () => void; onNavigate: (path: string) => void; open: boolean }) {
  const location = useLocation();
  const { nostr } = useNostr();
  // NPool caches connections by exact URL, so reuse configured spellings of the
  // same relay (including trailing-slash differences) for chat subscriptions.
  const chatRelays = useChatRelays();
  const { canModerate, hidden: hiddenMessages, moderate, moderating } = useChatModeration({ polling: true });
  const [showHidden, setShowHidden] = useState(false);
  const [hideTarget, setHideTarget] = useState<NostrEvent | null>(null);
  const [hideReason, setHideReason] = useState('');
  const [messages, setMessages] = useState<NostrEvent[]>([]);
  const [reactions, setReactions] = useState<NostrEvent[]>([]);
  const [pendingReaction, setPendingReaction] = useState<string | null>(null);
  const reactionPendingRef = useRef(false);
  const [relayStatus, setRelayStatus] = useState<Record<string, 'connecting' | 'ready' | 'retrying'>>({});
  const [text, setText] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Mentions picked in this draft: display text (e.g. "@Name") mapped to the person's pubkey.
  const [mentions, setMentions] = useState<Map<string, string>>(new Map());
  const [mentionQuery, setMentionQuery] = useState<{ start: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionSearch = useMentionSearch(mentionQuery?.query ?? '', !!mentionQuery);
  const mentionOpen = !!mentionQuery;
  // Find an active "@query" that ends at the caret and starts a word, so emails and "foo@bar" are not treated as mentions.
  const findMentionQuery = (value: string, caret: number): { start: number; query: string } | null => {
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]{0,64})$/.exec(before);
    if (!match) return null;
    return { start: before.length - match[1].length - 1, query: match[1] };
  };
  const pickMention = (candidate: MentionCandidate) => {
    const field = composerRef.current;
    const caret = field?.selectionStart ?? text.length;
    const active = mentionQuery ?? findMentionQuery(text, caret);
    if (!active) return;
    const display = `@${candidate.name}`;
    const next = `${text.slice(0, active.start)}${display} ${text.slice(caret)}`;
    if (next.length > 4000) { setNotice('That mention would exceed the 4000-character limit.'); return; }
    setMentions(current => new Map(current).set(display, candidate.pubkey));
    setText(next);
    setMentionQuery(null);
    setMentionIndex(0);
    const nextCaret = active.start + display.length + 1;
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(nextCaret, nextCaret);
    });
  };
  const onComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl+Enter (or Cmd+Enter on macOS) sends the message, even while the mention picker is open.
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!sending) void send();
      return;
    }
    if (!mentionOpen) return;
    if (event.key === 'Escape') { event.preventDefault(); setMentionQuery(null); return; }
    if (mentionCandidates.length === 0) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setMentionIndex(index => (index + 1) % mentionCandidates.length); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); setMentionIndex(index => (index - 1 + mentionCandidates.length) % mentionCandidates.length); return; }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      pickMention(mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)]);
    }
  };
  // Insert at the caret (or replace the selection), then put the caret after the emoji.
  const insertEmoji = (emoji: string) => {
    const field = composerRef.current;
    const start = field?.selectionStart ?? text.length;
    const end = field?.selectionEnd ?? text.length;
    const next = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
    if (next.length > 4000) { setNotice('That emoji would exceed the 4000-character limit.'); return; }
    setText(next);
    setNotice('');
    setEmojiOpen(false);
    const caret = start + emoji.length;
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(caret, caret);
    });
  };
  const [replyTo, setReplyTo] = useState<NostrEvent | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  // Relay outcome notices apply to the action that produced them; clear them so they don't look like they describe a newer action.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [linkStatus, setLinkStatus] = useState<{ text: string; href?: string } | null>(null);
  const linkRequest = useRef(0);
  useEffect(() => { ++linkRequest.current; }, [location.key, open]);
  const openLink = (link: { path: string; short: boolean }, href: string) => {
    const request = ++linkRequest.current;
    setLinkStatus(null);
    if (!link.short) { onNavigate(link.path); return; }
    setLinkStatus({ text: 'Opening shared audio…' });
    // Same-origin redirects expose the final URL. Cross-origin deployments may
    // need the short-link server to allow CORS; never follow a non-Ostrify target.
    void (async () => {
      try {
        const response = await fetch(href, { credentials: 'omit', signal: AbortSignal.timeout(8000), referrerPolicy: 'no-referrer' });
        if (!response.ok || !response.redirected) throw new Error('The short link could not be resolved.');
        const target = chatOstrifyLink(response.url);
        if (!target || target.short || new URL(response.url).pathname !== '/audio') throw new Error('The short link has an unsupported destination.');
        if (request !== linkRequest.current) return;
        setLinkStatus(null);
        onNavigate(target.path);
      } catch {
        if (request !== linkRequest.current) return;
        setLinkStatus({ text: 'Couldn’t open this short link here. It may have expired or the service may be unavailable.', href });
      }
    })();
  };
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const authors = [...new Set(messages.map(message => message.pubkey))].sort();
  const authorKey = authors.join('|');
  const authorProfiles = useQuery({
    queryKey: ['community-chat-authors', authorKey],
    enabled: authors.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const requested = new Set(authorKey.split('|').filter(Boolean));
      const events = await nostr.query([{ kinds: [0], authors: [...requested], limit: Math.max(100, requested.size * 3) }], { signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) });
      const latest = new Map<string, NostrEvent>();
      for (const event of events) {
        if (event.kind !== 0 || !requested.has(event.pubkey)) continue;
        const prior = latest.get(event.pubkey);
        if (!prior || isNewerReplaceableEvent(event, prior)) latest.set(event.pubkey, event);
      }
      const profiles: Record<string, { name?: string; picture?: string }> = {};
      for (const [pubkey, event] of latest) {
        try {
          const metadata = NSchema.json().pipe(NSchema.metadata()).parse(event.content);
          profiles[pubkey] = { name: metadata.display_name || metadata.name, picture: sanitizeUrl(metadata.picture) };
        } catch { /* A malformed profile uses the fallback name. */ }
      }
      return profiles;
    },
  });
  // People already in the chat come first, so a short query still finds them when relay search misses.
  const chatMentionCandidates: MentionCandidate[] = mentionQuery ? Object.entries(authorProfiles.data ?? {})
    .filter(([pubkey]) => pubkey !== user.pubkey)
    .map(([pubkey, profile]) => ({ pubkey, name: profile.name || genUserName(pubkey), picture: profile.picture, haystack: `${profile.name ?? ''} ${nip19.npubEncode(pubkey)}`.toLowerCase() }))
    .filter(candidate => matchMention(candidate, mentionQuery.query))
    .slice(0, 8) : [];
  const mentionCandidates: MentionCandidate[] = mentionQuery ? [...new Map([...chatMentionCandidates, ...(mentionSearch.data ?? [])].map(candidate => [candidate.pubkey, candidate])).values()].slice(0, 8) : [];

  useEffect(() => {
    const controller = new AbortController();
    const updateStatus = (relay: string, status: 'connecting' | 'ready' | 'retrying') => {
      if (!controller.signal.aborted) setRelayStatus(current => ({ ...current, [relay]: status }));
    };
    const watch = async (relay: string) => {
      while (!controller.signal.aborted) {
        updateStatus(relay, 'connecting');
        const attempt = new AbortController();
        const timer = setTimeout(() => attempt.abort(), 8000);
        try {
          for await (const message of nostr.relay(relay).req([{ kinds: [1111], '#A': [CHAT_COORDINATE], limit: CHAT_LIMIT }], { signal: AbortSignal.any([controller.signal, attempt.signal]) })) {
            if (message[0] === 'EOSE') { clearTimeout(timer); updateStatus(relay, 'ready'); }
            if (message[0] !== 'EVENT') continue;
            const event = message[2];
            if (event.kind !== 1111 || !event.tags.some(tag => tag[0] === 'A' && tag[1] === CHAT_COORDINATE) || !verifyEvent(event)) continue;
            setMessages(current => [...new Map([...current, event].map(item => [item.id, item])).values()].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id)).slice(0, CHAT_LIMIT));
          }
        } catch { /* A relay can fail independently; retry without losing messages. */ }
        finally { clearTimeout(timer); }
        if (controller.signal.aborted) break;
        updateStatus(relay, 'retrying');
        await new Promise<void>(resolve => {
          const timeout = setTimeout(done, 5000);
          function done() { clearTimeout(timeout); controller.signal.removeEventListener('abort', done); resolve(); }
          controller.signal.addEventListener('abort', done, { once: true });
        });
      }
    };
    for (const relay of chatRelays) void watch(relay);
    return () => controller.abort();
  }, [chatRelays, nostr]);

  const messageIds = messages.map(message => message.id).sort().join('|');
  useEffect(() => {
    if (!messageIds) return;
    const ids = messageIds.split('|');
    const targets = new Set(ids);
    const controller = new AbortController();
    const watch = async (relay: string) => {
      while (!controller.signal.aborted) {
        const attempt = new AbortController();
        const timer = setTimeout(() => attempt.abort(), 8000);
        try {
          for await (const item of nostr.relay(relay).req([{ kinds: [7], '#e': ids, limit: 3000 }], { signal: AbortSignal.any([controller.signal, attempt.signal]) })) {
            if (item[0] === 'EOSE') clearTimeout(timer);
            if (item[0] !== 'EVENT') continue;
            const event = item[2];
            const target = event.tags.filter(tag => tag[0] === 'e').at(-1)?.[1];
            if (event.kind !== 7 || !target || !targets.has(target) || !CHAT_REACTIONS.some(reaction => reaction.emoji === event.content) || !verifyEvent(event)) continue;
            setReactions(current => [...new Map([...current.filter(reaction => targets.has(reaction.tags.filter(tag => tag[0] === 'e').at(-1)?.[1] ?? '')), event].map(reaction => [reaction.id, reaction])).values()].slice(-5000));
          }
        } catch { /* Retry independently if a chat relay disconnects. */ }
        finally { clearTimeout(timer); }
        if (controller.signal.aborted) break;
        await new Promise<void>(resolve => {
          const timeout = setTimeout(done, 5000);
          function done() { clearTimeout(timeout); controller.signal.removeEventListener('abort', done); resolve(); }
          controller.signal.addEventListener('abort', done, { once: true });
        });
      }
    };
    for (const relay of chatRelays) void watch(relay);
    return () => controller.abort();
  }, [chatRelays, messageIds, nostr]);

  const react = async (message: NostrEvent, emoji: string) => {
    if (reactionPendingRef.current || reactions.some(reaction => reaction.pubkey === user.pubkey && reaction.content === emoji && reaction.tags.filter(tag => tag[0] === 'e').at(-1)?.[1] === message.id)) return;
    reactionPendingRef.current = true;
    setPendingReaction(message.id); setNotice('');
    try {
      const event = await user.signer.signEvent({ kind: 7, content: emoji, created_at: Math.floor(Date.now() / 1000), tags: [['e', message.id, chatRelays[0], message.pubkey], ['p', message.pubkey, chatRelays[0]], ['k', String(message.kind)]] });
      if (event.pubkey !== user.pubkey || !verifyEvent(event)) throw new Error('The signer returned an invalid reaction or a different account.');
      const outcomes = await Promise.allSettled(chatRelays.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(5000) })));
      const accepted = outcomes.filter(outcome => outcome.status === 'fulfilled').length;
      if (!accepted) throw new Error('No relay confirmed the reaction. It may still have arrived; check before retrying.');
      setReactions(current => [...new Map([...current, event].map(reaction => [reaction.id, reaction])).values()]);
      if (accepted < chatRelays.length) setNotice(`Reaction accepted by ${accepted} of ${chatRelays.length} relays. It may not appear everywhere.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not send the reaction.');
    } finally { reactionPendingRef.current = false; setPendingReaction(null); }
  };

  useEffect(() => {
    const viewport = messagesEndRef.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [messages.length]);

  const chatAuthorName = (pubkey: string) => pubkey === user.pubkey ? 'yourself' : authorProfiles.data?.[pubkey]?.name || genUserName(pubkey);
  const quoteFor = (message: NostrEvent): ChatQuote | undefined => {
    const parentId = message.tags.find(tag => tag[0] === 'e')?.[1];
    if (!parentId) return undefined;
    const parent = messages.find(item => item.id === parentId);
    return parent ? { name: chatAuthorName(parent.pubkey), text: truncateQuote(parent.content) } : null;
  };

  // Re-render while cooling down so the countdown and send button stay current.
  const [clock, setClock] = useState(() => Date.now());
  const sendWaitMs = chatSendWaitMs(readChatSends(user.pubkey), clock);
  const cooling = sendWaitMs > 0;
  useEffect(() => {
    if (!cooling) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [cooling]);

  const send = async () => {
    if (!text.trim() || sending) return;
    // Turn each picked "@Name" that is still in the text into a nostr: reference, and notify that person with a p tag.
    let body = text.trim();
    const mentioned: string[] = [];
    for (const [display, pubkey] of mentions) {
      if (!body.includes(display)) continue;
      body = body.split(display).join(`nostr:${nip19.npubEncode(pubkey)}`);
      if (!mentioned.includes(pubkey)) mentioned.push(pubkey);
    }
    if (!body) return;
    const waitMs = chatSendWaitMs(readChatSends(user.pubkey), Date.now());
    if (waitMs > 0) { setClock(Date.now()); setNotice(`Slow down. You can send again in ${Math.ceil(waitMs / 1000)}s.`); return; }
    setSending(true); setNotice('');
    try {
      const parent = replyTo;
      // Replies to your own message do not notify you; otherwise the replied-to author gets a p tag and their read relays.
      const recipient = parent && parent.pubkey !== user.pubkey ? parent.pubkey : undefined;
      // Mentioned people (other than yourself) are notified with a p tag, and their read relays are targeted too.
      const mentionedOthers = mentioned.filter(pubkey => pubkey !== user.pubkey && pubkey !== recipient);
      const mentionRelays = await Promise.all(mentionedOthers.map(pubkey => chatRecipientReadRelays(nostr, pubkey, chatRelays)));
      const recipientRelays = recipient ? await chatRecipientReadRelays(nostr, recipient, chatRelays) : [];
      const mentionTags = mentionedOthers.map(pubkey => ['p', pubkey, chatRelays[0]]);
      const tags = parent
        ? [
          ['A', CHAT_COORDINATE, chatRelays[0]], ['P', CHAT_OWNER], ['K', '34550'],
          ['e', parent.id, chatRelays[0], parent.pubkey], ['k', String(parent.kind)],
          ...(recipient ? [['p', recipient, chatRelays[0]]] : []),
          ...mentionTags,
        ]
        : [['A', CHAT_COORDINATE, chatRelays[0]], ['a', CHAT_COORDINATE, chatRelays[0]], ['P', CHAT_OWNER], ['p', CHAT_OWNER], ['K', '34550'], ['k', '34550'], ...mentionTags];
      const event = await user.signer.signEvent({ kind: 1111, content: body, created_at: Math.floor(Date.now() / 1000), tags });
      if (event.pubkey !== user.pubkey || !verifyEvent(event)) throw new Error('The signer returned an invalid event or a different account.');
      const targets = [...new Set([...chatRelays, ...recipientRelays, ...mentionRelays.flat()])];
      const outcomes = await Promise.allSettled(targets.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(5000) })));
      const accepted = outcomes.filter(outcome => outcome.status === 'fulfilled').length;
      if (!accepted) throw new Error('No relay confirmed the message. It may still have arrived; check before retrying.');
      recordChatSend(user.pubkey, Date.now());
      setClock(Date.now());
      setMessages(current => [...new Map([...current, event].map(item => [item.id, item])).values()].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id)).slice(0, CHAT_LIMIT));
      setText('');
      setMentions(new Map());
      setMentionQuery(null);
      setReplyTo(null);
      if (accepted < targets.length) setNotice(`Message accepted by ${accepted} of ${targets.length} relays. It may not appear everywhere.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not send the message.');
    } finally { setSending(false); }
  };
  const hideMessage = async () => {
    if (!hideTarget) return;
    try {
      const result = await moderate({ messageId: hideTarget.id, action: 'hide', reason: hideReason });
      setHideTarget(null);
      setNotice(result.accepted < result.total ? `Hidden. Accepted by ${result.accepted} of ${result.total} relays.` : 'Message hidden for everyone.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not hide the message.');
    }
  };
  const restore = async (message: NostrEvent) => {
    try {
      await moderate({ messageId: message.id, action: 'show' });
      setNotice('Message restored.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not restore the message.');
    }
  };
  const connected = chatRelays.filter(relay => relayStatus[relay] === 'ready').length;
  const waiting = chatRelays.some(relay => !relayStatus[relay] || relayStatus[relay] === 'connecting');
  return <section aria-label="Ostrify Chat" className="relative flex h-full min-w-0 flex-col overflow-hidden bg-card md:rounded-lg md:border md:border-border/70">
    <Dialog open={!!hideTarget} onOpenChange={next => { if (!next && !moderating) setHideTarget(null); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Hide message for everyone?</DialogTitle>
          <DialogDescription>The message disappears from Ostrify Chat for all users. Moderators can still see and restore it. The reason is shared only with the other moderator.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="chat-hide-reason">Reason (optional)</Label>
          <Input id="chat-hide-reason" value={hideReason} maxLength={280} onChange={event => setHideReason(event.target.value)} placeholder="e.g. spam" />
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={moderating} onClick={() => setHideTarget(null)}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={moderating} onClick={() => void hideMessage()}>{moderating ? 'Hiding…' : 'Hide message'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <div className="flex items-start justify-between gap-2 border-b border-border/70 px-4 py-4">
      <div>
        <h2 className="flex items-center gap-2 font-semibold"><MessageCircle className="size-5 text-primary" /> Ostrify Chat</h2>
        <p className="mt-1 hidden text-sm text-muted-foreground md:block">Public Nostr community</p>
        <a href="https://armada.buzz/invite/naddr1qvzqqqyzz5pzql6aq5wf4zcwmwwx5t3stdx5f9ap9f02yjxsl6vsxew89wtx7xn7qqqqcz4j64#BAADAQIDgJVjMH_fET-ZLuuQN4DYNw" target="_blank" rel="noopener noreferrer" className="mt-2 hidden rounded-sm text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary md:inline-block">Join Ostrify on Armada <span className="sr-only">(opens in a new tab)</span></a>
      </div>
      <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Close chat" onClick={onClose}><X className="size-4" /></Button>
    </div>
    <div className="border-b border-border/50 px-4 py-2 text-xs text-muted-foreground" role="status">{waiting && !connected ? 'Connecting to chat relays…' : `${connected} of ${chatRelays.length} chat relays connected${connected < chatRelays.length ? ' · Messages may be incomplete' : ''}`}</div>
    {/* Radix's default display: table content wrapper can grow wider than the chat viewport. */}
    {canModerate && <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-secondary/60 px-4 py-2 text-xs">
      <Label htmlFor="chat-show-hidden" className="font-medium text-foreground">Show hidden messages <span className="font-normal text-muted-foreground">({hiddenMessages.size} hidden)</span></Label>
      <Switch id="chat-show-hidden" checked={showHidden} onCheckedChange={setShowHidden} />
    </div>}
    <ScrollArea type="always" className="min-h-0 flex-1 px-4 py-4 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full"><div className="min-w-0 space-y-4">
      {messages.length === 0 ? <p className="text-sm text-muted-foreground">{waiting ? 'Loading recent messages…' : 'No messages found on responding relays yet.'}</p> : [...messages].reverse().filter(message => showHidden || !hiddenMessages.has(message.id)).map(message => <ChatMessage key={message.id} message={message} name={authorProfiles.data?.[message.pubkey]?.name} picture={authorProfiles.data?.[message.pubkey]?.picture} own={message.pubkey === user.pubkey} reactions={reactions.filter(reaction => reaction.tags.filter(tag => tag[0] === 'e').at(-1)?.[1] === message.id)} userPubkey={user.pubkey} onReact={(target, emoji) => void react(target, emoji)} onReply={target => { setReplyTo(target); setNotice(''); }} onOpenLink={openLink} pending={pendingReaction !== null} chatRelays={chatRelays} quote={quoteFor(message)} hidden={hiddenMessages.get(message.id)} moderator={canModerate ? { canModerate, moderating, onHide: target => { setHideTarget(target); setHideReason(''); }, onRestore: target => void restore(target) } : undefined} />)}
      <div ref={messagesEndRef} />
    </div></ScrollArea>
    <div className="space-y-2 border-t border-border/70 p-4">
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {linkStatus && <p role="status" className="text-sm text-muted-foreground">{linkStatus.text}{linkStatus.href && <> <a href={linkStatus.href} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline">Open original link in a new tab</a></>}</p>}
      {replyTo && <div className="flex items-start justify-between gap-2 rounded-md border-l-2 border-primary bg-secondary px-3 py-2 text-xs">
        <p className="min-w-0 [overflow-wrap:anywhere]"><span className="font-semibold text-foreground">Replying to {chatAuthorName(replyTo.pubkey)}</span> <span className="text-muted-foreground">{truncateQuote(replyTo.content)}</span></p>
        <Button type="button" variant="ghost" size="icon" className="size-6 shrink-0" aria-label="Cancel reply" onClick={() => setReplyTo(null)}><X className="size-3" /></Button>
      </div>}
      <div className="relative">
        {mentionOpen && <MentionPicker id="chat-mention-list" candidates={mentionCandidates} activeIndex={Math.min(mentionIndex, Math.max(0, mentionCandidates.length - 1))} loading={mentionSearch.isFetching} onPick={pickMention} onHover={setMentionIndex} />}
        <Textarea
          ref={composerRef}
          aria-label="Message Ostrify Chat"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          aria-autocomplete={mentionOpen ? 'list' : undefined}
          aria-expanded={mentionOpen}
          aria-controls={mentionOpen ? 'chat-mention-list' : undefined}
          aria-activedescendant={mentionOpen && mentionCandidates.length ? `chat-mention-list-${Math.min(mentionIndex, mentionCandidates.length - 1)}` : undefined}
          placeholder={replyTo ? 'Write a reply' : 'Message Ostrify Chat'}
          value={text}
          maxLength={4000}
          onChange={event => {
            const value = event.target.value;
            setText(value);
            setNotice('');
            setMentionQuery(findMentionQuery(value, event.target.selectionStart ?? value.length));
            setMentionIndex(0);
          }}
          onKeyDown={onComposerKeyDown}
          onClick={event => setMentionQuery(findMentionQuery(event.currentTarget.value, event.currentTarget.selectionStart ?? 0))}
          disabled={sending}
          className="pr-11"
        />
        <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="absolute bottom-2 right-2 size-8 text-muted-foreground hover:text-foreground" aria-label="Insert emoji" title="Insert emoji" disabled={sending}>
              <SmilePlus className="size-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" side="top" className="w-auto p-2" aria-label="Emoji picker">
            <div role="grid" aria-label="Emoji" className="grid grid-cols-8 gap-1">
              {CHAT_EMOJI.map(emoji => <Button key={emoji} type="button" variant="ghost" size="icon" className="size-8 text-lg" aria-label={`Insert ${emoji}`} onClick={() => insertEmoji(emoji)}>{emoji}</Button>)}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <Button className="w-full" title="Send message (Ctrl+Enter)" disabled={!text.trim() || sending || cooling} onClick={() => void send()}><Send className="size-4" /> {sending ? 'Sending…' : cooling ? `Wait ${Math.ceil(sendWaitMs / 1000)}s` : 'Send message'}</Button>
    </div>
  </section>;
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [fullscreen, setFullscreen] = useState(() => document.fullscreenElement === document.documentElement);
  const { toast } = useToast();
  useEffect(() => {
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === document.documentElement);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast({ title: 'Fullscreen unavailable', description: 'Your browser or embedding page did not allow fullscreen.', variant: 'destructive' });
    }
  };
  const [chatOpenedFor, setChatOpenedFor] = useState<string | null>(null);
  const { setContentPane, expanded } = useTunestrPlayer();
  const queryClient = useQueryClient();
  const [homeSessionScope] = useState(() => crypto.randomUUID());
  const previousHomeAccount = useRef<string | undefined>(undefined);
  const [activePanel, setActivePanel] = useState<'friends' | 'queue' | 'notifications' | 'chat' | null>(null);
  const [listeningLocation, setListeningLocation] = useState<string | null>(null);
  const { pathname, key: locationKey } = useLocation();
  const [previousLocationKey, setPreviousLocationKey] = useState(locationKey);
  if (previousLocationKey !== locationKey) {
    setPreviousLocationKey(locationKey);
    setListeningLocation(null);
  }
  const nowPlayingOpen = listeningLocation === locationKey && !expanded;
  // Mobile sheets clear the player bar, except while the room is open on phones (the bar is hidden then).
  // These sheets only render below md, where the bar is hidden while the room is open.
  const sheetBottom = nowPlayingOpen ? 'bottom-0' : 'bottom-28';
  const friendsPageOpen = pathname === '/friends';
  const { user } = useCurrentUser();
  const accountScope = `${homeSessionScope}:${user?.pubkey ?? 'public'}`;
  useEffect(() => {
    const previousScope = previousHomeAccount.current;
    previousHomeAccount.current = accountScope;
    if (previousScope && previousScope !== accountScope) {
      void queryClient.removeQueries({ queryKey: ['home-session', previousScope] });
    }
  }, [accountScope, queryClient]);
  const followedPeople = useFollowedPeople();
  const mutualPeople = useMutualPeople(user?.pubkey, followedPeople.people, 60_000);
  const mutualKeys = followedPeople.people.filter(pubkey => mutualPeople.data?.includes(pubkey));
  const friendKey = mutualKeys.join('|');
  const statuses = useFriendStatuses(mutualKeys, activePanel === 'friends' ? 5_000 : 60_000);
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const { previousTo } = usePreviousLocation();
  useEffect(() => {
    if ((!friendsPageOpen && activePanel !== 'friends') || !user || !followedPeople.hasReadRelays || !friendKey) return;
    void statuses.refetch();
  }, [friendsPageOpen, activePanel, user, followedPeople.hasReadRelays, friendKey, statuses.refetch]);
  const togglePanel = (panel: 'friends' | 'queue' | 'notifications' | 'chat') => {
    if (panel === 'chat' && user) setChatOpenedFor(user.pubkey);
    setActivePanel(current => current === panel ? null : panel);
  };
  const visiblePanel = activePanel === 'chat' && !user ? null : activePanel;
  const shouldMountChat = !!user && chatOpenedFor === user.pubkey;
  const { hidden: hiddenChatMessages } = useChatModeration();
  const chatUnread = useChatUnread(user?.pubkey, visiblePanel === 'chat', hiddenChatMessages);
  const chatLabel = `Ostrify Chat${chatUnread > 0 ? `, ${chatUnread > 9 ? '9+' : chatUnread} unread` : ''}`;

  return (
    <div className="ostrify-shell fixed inset-x-0 top-0 flex h-svh flex-col overflow-hidden text-foreground">
      <div className="flex-1 flex min-h-0 gap-0 md:gap-2 md:p-2">
        {/* Desktop sidebar */}
        <aside className={`relative z-20 hidden h-full min-h-0 shrink-0 md:flex ${sidebarCollapsed ? 'w-0' : 'w-64'} motion-safe:transition-[width] motion-safe:duration-300`}>
          <div id="desktop-sidebar" className="h-full min-h-0 overflow-hidden" inert={sidebarCollapsed} aria-hidden={sidebarCollapsed}>
            <Sidebar />
          </div>
          <button
            type="button"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            aria-controls="desktop-sidebar"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setSidebarCollapsed(value => !value)}
            className="absolute -right-2 top-1/2 z-30 flex h-12 w-7 translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {sidebarCollapsed ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
          </button>
        </aside>

        {/* Main content and docked utility panels */}
        <div className="flex min-h-0 min-w-0 flex-1 gap-0 overflow-hidden md:gap-2">
        <div className="ostrify-main relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:rounded-2xl">
          <div aria-hidden="true" className="ostrify-atmosphere pointer-events-none absolute inset-x-0 top-0 z-0 h-[500px]" />
          {/* Top bar */}
          <header className="ostrify-header relative z-10 flex h-auto shrink-0 flex-col gap-1 border-b px-3 py-2 sm:h-16 sm:flex-row sm:items-center sm:justify-between sm:gap-2 sm:px-5 sm:py-0">
            <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:flex-1 sm:gap-2">
              {/* Mobile menu */}
              <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="shrink-0 md:hidden" aria-label="Open menu">
                    <Menu className="size-5" />
                  </Button>
                </SheetTrigger>
                <SheetContent side="left" className="p-0 w-72 bg-sidebar">
                  <SheetTitle className="sr-only">Navigation</SheetTitle>
                  <SheetDescription className="sr-only">
                    Browse Ostrify and your library
                  </SheetDescription>
                  <Sidebar onNavigate={() => setMobileOpen(false)} />
                </SheetContent>
              </Sheet>
              <Button type="button" variant="ghost" size="icon" aria-label="Back" title="Back" onClick={() => previousTo ? navigate(-1) : navigate("/", { replace: true })} className="hidden size-10 shrink-0 rounded-full bg-secondary text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary sm:flex">
                <ArrowLeft className="size-5" />
              </Button>
              <Link to="/" aria-label="Home" title="Home" className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary sm:flex">
                <Home className="size-5 fill-current" />
              </Link>
              {typeof document.documentElement.requestFullscreen === 'function' && <Button type="button" variant="ghost" size="icon" aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} title={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} aria-pressed={fullscreen} onClick={() => void toggleFullscreen()} className="hidden size-10 shrink-0 rounded-full bg-secondary text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary md:flex">
                {fullscreen ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
              </Button>}
              <div className="flex min-w-0 flex-1 items-center justify-center sm:px-2">
                <GlobalSearch />
              </div>
            </div>
            <div className="hidden shrink-0 items-center gap-1 sm:flex">
                {user && <Button type="button" variant="ghost" size="icon" className={`relative rounded-full ${visiblePanel === 'chat' ? 'bg-accent' : ''}`} aria-label={chatLabel} aria-pressed={visiblePanel === 'chat'} onClick={() => togglePanel('chat')}><MessageCircle className="size-5" /><ChatUnreadBadge count={chatUnread} /></Button>}
              <NotificationsBell open={activePanel === 'notifications'} onToggle={() => togglePanel('notifications')} />
              <FriendsActivitySheet open={activePanel === 'friends'} liveFriendCount={statuses.data?.length ?? 0} onToggle={() => togglePanel('friends')} />
            </div>
            <div className="ml-auto hidden shrink-0 sm:block">
              <LoginArea className="max-w-60" />
            </div>
            <div className="flex w-full items-center justify-between border-t border-border/40 pt-1 sm:hidden">
              <div className="flex items-center gap-2">
              {user && <Button type="button" variant="ghost" size="icon" className={`relative rounded-full ${visiblePanel === 'chat' ? 'bg-accent' : ''}`} aria-label={chatLabel} aria-pressed={visiblePanel === 'chat'} onClick={() => togglePanel('chat')}><MessageCircle className="size-5" /><ChatUnreadBadge count={chatUnread} /></Button>}
                <NotificationsBell open={activePanel === 'notifications'} onToggle={() => togglePanel('notifications')} />
                <FriendsActivitySheet open={activePanel === 'friends'} liveFriendCount={statuses.data?.length ?? 0} onToggle={() => togglePanel('friends')} />
                <Button type="button" variant="ghost" size="icon" className="rounded-full" aria-label="Refresh page" title="Refresh page" onClick={() => window.location.reload()}>
                  <RefreshCw className="size-5" />
                </Button>
              </div>
              <LoginArea className="max-w-60" />
            </div>
          </header>

          {/* The player stays mounted here while switching between the pane and the floating dock. */}
          <div ref={setContentPane} className="relative z-10 flex min-h-0 min-w-0 flex-1">
            <div className={nowPlayingOpen ? 'hidden' : 'flex min-h-0 min-w-0 flex-1'} inert={expanded || nowPlayingOpen} aria-hidden={expanded || nowPlayingOpen}>
              <ScrollArea type="always" className="app-content-scroll relative min-w-0 max-w-full flex-1 min-h-0 bg-transparent">
                <div className="min-w-0 max-w-full overflow-x-hidden pb-6">
                  <HostSharingBanner />
                  <MemberFollowingBanner />
                  <RoomMeshHost>
                    <HostRoomSharing />
                    <MemberRoomFollowing />
                    <HomeSessionProvider value={accountScope}>{children}</HomeSessionProvider>
                  </RoomMeshHost>
                </div>
              </ScrollArea>
            </div>
            {nowPlayingOpen && <NowPlaying open onOpenChange={open => setListeningLocation(open ? locationKey : null)} onQueueToggle={() => togglePanel('queue')} />}
          </div>
        </div>
        {!isMobile && <aside aria-hidden={!visiblePanel || visiblePanel === 'chat'} className={`h-full shrink-0 overflow-hidden transition-[width,opacity] duration-300 ease-in-out ${visiblePanel === 'friends' ? 'w-72 opacity-100 lg:w-80' : visiblePanel === 'queue' ? 'w-80 opacity-100 xl:w-96' : visiblePanel === 'notifications' ? 'w-72 opacity-100 lg:w-80' : 'w-0 opacity-0'}`}>
          {visiblePanel === 'friends' && <FriendsActivityPanel open user={user} followedPeople={followedPeople} mutualPeople={mutualPeople} statuses={statuses} onClose={() => setActivePanel(null)} />}
          {visiblePanel === 'queue' && <QueuePanel open onClose={() => setActivePanel(null)} />}
          {visiblePanel === 'notifications' && <NotificationsPanel onClose={() => setActivePanel(null)} />}

        </aside>}
        {isMobile && visiblePanel && <button type="button" className={`fixed inset-x-0 top-0 z-30 bg-black/45 backdrop-blur-[1px] ${sheetBottom}`} aria-label="Close open panel" onClick={() => setActivePanel(null)} />}
        {isMobile && <div className={`fixed inset-x-0 z-40 ${sheetBottom} transition-[transform,opacity] duration-300 ease-in-out ${visiblePanel && visiblePanel !== 'chat' ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-full opacity-0'}`} aria-hidden={!visiblePanel || visiblePanel === 'chat'} inert={!visiblePanel || visiblePanel === 'chat'}>
          <div className="mx-auto h-[min(72dvh,38rem)] w-full max-w-xl overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl pb-[env(safe-area-inset-bottom)]">
            {visiblePanel === 'friends' && <FriendsActivityPanel open user={user} followedPeople={followedPeople} mutualPeople={mutualPeople} statuses={statuses} onClose={() => setActivePanel(null)} />}
            {visiblePanel === 'queue' && <QueuePanel open onClose={() => setActivePanel(null)} />}
            {visiblePanel === 'notifications' && <NotificationsPanel onClose={() => setActivePanel(null)} />}

          </div>
        </div>}
        {shouldMountChat && user && <div
          aria-hidden={visiblePanel !== 'chat'}
          inert={visiblePanel !== 'chat'}
          className={isMobile
            ? `fixed inset-x-0 z-40 ${sheetBottom} mx-auto h-[min(84dvh,46rem)] w-full max-w-xl overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl transition-[transform,opacity] duration-300 ${visiblePanel === 'chat' ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-full opacity-0'}`
: `h-full shrink-0 overflow-hidden transition-[width,opacity] duration-300 ${visiblePanel === 'chat' ? 'w-72 opacity-100 xl:w-80' : 'w-0 opacity-0'}`} 
        >
          <CommunityChatPanel key={user.pubkey} user={user} open={visiblePanel === 'chat'} onClose={() => setActivePanel(null)} onNavigate={path => {
            setListeningLocation(null);
            navigate(path);
            if (isMobile) setActivePanel(null);
            const viewport = document.querySelector<HTMLElement>('.app-content-scroll [data-slot="scroll-area-viewport"]');
            if (viewport) viewport.scrollTop = 0;
          }} />
        </div>}
        </div>
      </div>
 
      {/* Stays mounted while the room is open so playback never stops; it is hidden on phones because the room carries those controls. */}
      <div className={nowPlayingOpen ? 'max-md:hidden' : undefined}>
        <PlayerBar onQueueToggle={() => togglePanel('queue')} queueOpen={activePanel === 'queue'} nowPlayingOpen={nowPlayingOpen} videoExpanded={expanded} onNowPlayingToggle={() => setListeningLocation(nowPlayingOpen ? null : locationKey)} />
      </div>
    </div>
  );
}
