export interface FeedSummary {
  feedId: string;
  title: string;
  newestItemAt?: number;
}

// A production build asks the Worker on the site's own address: Cloudflare's
// cache only stores the Worker's answers there, not on workers.dev.
const PODCAST_INDEX_WORKER = (import.meta.env.VITE_PODCAST_INDEX_WORKER_URL ?? (import.meta.env.PROD ? '' : 'https://ostrify.lothendriel.workers.dev')).replace(/\/$/, '');
const FEED_ID = /^[1-9]\d{0,11}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The newest publish time and title of one Podcast Index feed, from a single Worker request.
 * The Worker's Podcast Index quota is shared by all users, so callers must fetch sparingly.
 */
export async function fetchPodcastIndexFeedSummary(feedId: string, signal: AbortSignal): Promise<FeedSummary> {
  if (!FEED_ID.test(feedId)) throw new Error('Invalid Podcast Index feed id');
  const response = await fetch(`${PODCAST_INDEX_WORKER}/api/podcast-index/podcasts/byfeedid?id=${feedId}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
  });
  if (!response.ok) throw new Error('Podcast Index feed unavailable');
  const data: unknown = await response.json();
  const feed = isRecord(data) && isRecord(data.feed) ? data.feed : undefined;
  const title = typeof feed?.title === 'string' ? feed.title.trim() : '';
  if (!feed || !title) throw new Error('Invalid Podcast Index feed response');
  const newest = feed.newestItemPubdate;
  return {
    feedId,
    title,
    ...(typeof newest === 'number' && Number.isFinite(newest) && newest > 0 ? { newestItemAt: newest } : {}),
  };
}
