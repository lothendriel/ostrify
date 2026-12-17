import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { useSeoMeta } from '@unhead/react';
import { ArrowLeft, CalendarDays, Newspaper } from 'lucide-react';
import { useAuthor } from '@/hooks/useAuthor';
import { newsTitle } from '@/lib/newsTitle';
import { QuoteNostrEventButton } from '@/components/music/QuoteNostrEventButton';
import { PageStatusBadge } from '@/components/music/PageStatusBadge';
import { Skeleton } from '@/components/ui/skeleton';
import { useReturnPath } from '@/lib/returnPath';
import { genUserName, sanitizeUrl } from '@/lib/sanitize';

const URL_PATTERN = /https?:\/\/[^\s<>"']+/g;

/** Turn plain text into text nodes, linking http(s) URLs that pass sanitizeUrl. */
function linkify(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = new RegExp(URL_PATTERN.source, 'g');
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const trimmed = match[0].replace(/[.,;:!?)\]]+$/, '');
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const href = sanitizeUrl(trimmed);
    const key = `${keyPrefix}-${match.index}`;
    nodes.push(href
      ? <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-2 hover:underline">{trimmed}</a>
      : trimmed);
    last = match.index + trimmed.length;
    pattern.lastIndex = last;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function tagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([tag]) => tag === name)?.[1]?.trim() || undefined;
}

/**
 * Dedicated in-app page for a music news post (kind 1 note or kind 30023
 * article), loaded by its NIP-19 identifier.
 */
export default function MusicNewsPostPage({ filter }: { filter: NostrFilter }) {
  const { nostr } = useNostr();
  const returnPath = useReturnPath('/music-news');
  const query = useQuery({
    queryKey: ['music-news-post', JSON.stringify(filter)],
    queryFn: async ({ signal }) => {
      const [event] = await nostr.query([{ ...filter, limit: 1 }], { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
      return event ?? null;
    },
  });
  const event = query.data ?? undefined;
  const author = useAuthor(event?.pubkey);
  const authorName = author.data?.metadata?.display_name || author.data?.metadata?.name || (event ? genUserName(event.pubkey) : '');
  const title = event?.kind === 30023 ? (tagValue(event, 'title') ?? 'Article') : event ? newsTitle(event) : 'Music news';
  const image = event ? sanitizeUrl(tagValue(event, 'image')) : undefined;
  const summary = event ? tagValue(event, 'summary') : undefined;
  const hashtags = event ? [...new Set(event.tags.flatMap(([name, value]) => name === 't' && value?.trim() ? [value.trim()] : []))] : [];
  const paragraphs = event ? event.content.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean) : [];
  const isArticle = event?.kind === 30023;
  const published = event ? new Date(event.created_at * 1000) : undefined;

  useSeoMeta({
    title: `${title} — Ostrify`,
    description: summary ?? (event ? event.content.slice(0, 160) : 'Music news on Nostr'),
  });

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <Link to={returnPath} className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Back to music news
      </Link>

      {query.isPending && (
        <div className="space-y-4 rounded-xl border bg-card p-6" aria-label="Loading music news post">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-10 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      )}

      {!query.isPending && !event && (
        <div className="rounded-xl border border-dashed p-8 text-center">
          {query.isError && <PageStatusBadge className="mb-4" showRelaySettingsLink issues={[{ label: "This music news post couldn't be loaded from your relays" }]} onRetry={() => void query.refetch()} isRetrying={query.isFetching} />}
          <h1 className="text-xl font-semibold">Post not found</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            This music news post couldn’t be loaded from your enabled read relays. It may have been removed or may not be available yet.
          </p>
        </div>
      )}

      {event && published && (
        <article className="overflow-hidden rounded-xl border bg-card shadow-sm">
          {image && <img src={image} alt="" referrerPolicy="no-referrer" className="max-h-96 w-full bg-secondary object-contain" />}
          <div className="space-y-6 p-5 sm:p-8">
            <header className="space-y-3">
              <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-primary">
                <Newspaper className="size-4" aria-hidden="true" />
                {isArticle ? 'Article' : 'Nostr post'}
              </p>
              {isArticle
                ? <h1 className="break-words text-3xl font-bold leading-tight sm:text-4xl">{title}</h1>
                : <h1 className="sr-only">{title}</h1>}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <Link to={`/${nip19.npubEncode(event.pubkey)}`} className="font-medium text-foreground hover:text-primary hover:underline">{authorName}</Link>
                <span aria-hidden="true">·</span>
                <time dateTime={published.toISOString()} className="inline-flex items-center gap-1">
                  <CalendarDays className="size-3.5" aria-hidden="true" />
                  {published.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
                </time>
              </div>
            </header>

            {summary && <p className="text-lg text-muted-foreground">{summary}</p>}

            <div className="space-y-4 text-base leading-relaxed">
              {paragraphs.map((paragraph, index) => (
                <p key={index} className="whitespace-pre-line break-words">{linkify(paragraph, `p${index}`)}</p>
              ))}
            </div>

            {hashtags.length > 0 && (
              <ul className="flex flex-wrap gap-2" aria-label="Topics">
                {hashtags.map(tag => (
                  <li key={tag} className="rounded-full bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">#{tag}</li>
                ))}
              </ul>
            )}

            <div className="flex flex-wrap gap-3 border-t pt-6">
              <QuoteNostrEventButton event={event} title={title} pageType="news post" />
            </div>
          </div>
        </article>
      )}
    </main>
  );
}
