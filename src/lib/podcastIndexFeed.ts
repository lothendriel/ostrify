export interface FeedSummary {
  feedId: string;
  title: string;
  newestItemAt?: number;
  /** The newest episode, when the feed lists one with a publish date. */
  itemId?: string;
  itemTitle?: string;
}

// A production build asks the Worker on the site's own address: Cloudflare's
// cache only stores the Worker's answers there, not on workers.dev.
const PODCAST_INDEX_WORKER = (import.meta.env.VITE_PODCAST_INDEX_WORKER_URL ?? (import.meta.env.PROD ? '' : 'https://ostrify.lothendriel.workers.dev')).replace(/\/$/, '');
const FEED_ID = /^[1-9]\d{0,11}$/;
const REQUEST_TIMEOUT_MS = 7000;
const ITEM_TITLE_LIMIT = 200;
/** An episode dated further ahead than this is a feed mistake, not a release. */
const FUTURE_TOLERANCE_SECONDS = 86400;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The newest dated episode in an `episodes/byfeedid` response. Episodes are not assumed to be in
 * order, and ones dated in the future are skipped so a bad date cannot mask later releases.
 */
export function parseNewestPodcastIndexEpisode(data: unknown, now = Math.floor(Date.now() / 1000)): { itemId: string; itemTitle: string; datePublished: number } | undefined {
  if (!isRecord(data) || !Array.isArray(data.items)) return undefined;
  let newest: { id: number; title: string; datePublished: number } | undefined;
  for (const raw of data.items) {
    if (!isRecord(raw)) continue;
    const id = typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0 && raw.id <= 999_999_999_999 ? raw.id : undefined;
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
    const datePublished = typeof raw.datePublished === 'number' && Number.isFinite(raw.datePublished) && raw.datePublished > 0
      ? Math.floor(raw.datePublished)
      : undefined;
    if (!id || !title || datePublished === undefined || datePublished > now + FUTURE_TOLERANCE_SECONDS) continue;
    if (!newest || datePublished > newest.datePublished) newest = { id, title, datePublished };
  }
  return newest ? { itemId: `podcast-index:episode:id:${newest.id}`, itemTitle: newest.title.slice(0, ITEM_TITLE_LIMIT), datePublished: newest.datePublished } : undefined;
}

/**
 * The newest publish time and title of one Podcast Index feed, from two Worker requests that
 * share the Worker's four-hour cache: the feed record names the feed, and the episode list says
 * what is newest. The feed record no longer carries a newest-item date, so the episode list is
 * what lets a notification open the new episode; without it the feed record's own date is used.
 * The Worker's Podcast Index quota is shared by all users, so callers must fetch sparingly.
 */
export async function fetchPodcastIndexFeedSummary(feedId: string, signal: AbortSignal): Promise<FeedSummary> {
  if (!FEED_ID.test(feedId)) throw new Error('Invalid Podcast Index feed id');
  const base = `${PODCAST_INDEX_WORKER}/api/podcast-index/`;
  const request = (path: string) => fetch(`${base}${path}?id=${feedId}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
  // The episode list is optional: when it cannot be read the summary falls back to the feed record.
  const [feedResponse, episodesResponse] = await Promise.all([
    request('podcasts/byfeedid'),
    request('episodes/byfeedid').catch((error: unknown) => {
      if (signal.aborted) throw error;
      return undefined;
    }),
  ]);
  if (!feedResponse.ok) throw new Error('Podcast Index feed unavailable');
  const data: unknown = await feedResponse.json();
  const feed = isRecord(data) && isRecord(data.feed) ? data.feed : undefined;
  const title = typeof feed?.title === 'string' ? feed.title.trim() : '';
  if (!feed || !title) throw new Error('Invalid Podcast Index feed response');
  const newest = feed.newestItemPubdate;
  const newestItemAt = typeof newest === 'number' && Number.isFinite(newest) && newest > 0 ? newest : undefined;
  let episode: ReturnType<typeof parseNewestPodcastIndexEpisode> = undefined;
  if (episodesResponse?.ok) {
    try {
      episode = parseNewestPodcastIndexEpisode(await episodesResponse.json());
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  return {
    feedId,
    title,
    ...(episode
      ? { newestItemAt: episode.datePublished, itemId: episode.itemId, itemTitle: episode.itemTitle }
      : newestItemAt ? { newestItemAt } : {}),
  };
}
