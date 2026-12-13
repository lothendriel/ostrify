import { useQuery } from '@tanstack/react-query';
import type { RadioStation } from '@/hooks/useRadioFavorites';
import { parseRadioStations, radioDirectoryRequest } from '@/lib/radio';
import { queryTerms, scoreSearchItem } from '@/lib/searchMatch';

const SEARCH_LIMIT = 12;

/**
 * Search live Radio Browser stations by name and by genre tag, then rank them with the
 * shared matcher. A station the directory returned for its tag is kept even when the
 * shown tags are truncated, so "jazz" still finds jazz stations. Disabled until the query
 * has at least 2 characters.
 */
export function useRadioSearch(query: string) {
  const term = query.trim();
  return useQuery<RadioStation[]>({
    queryKey: ['radio-browser', 'search', term.toLocaleLowerCase()],
    enabled: term.length >= 2,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => {
      const common = { hidebroken: 'true', is_https: 'true', order: 'clickcount', reverse: 'true', limit: String(SEARCH_LIMIT) };
      const byName = new URLSearchParams({ ...common, name: term });
      const byTag = new URLSearchParams({ ...common, tag: term.toLocaleLowerCase() });
      // Name and tag lookups are independent: one failing should not hide the other's matches.
      const [nameResults, tagResults] = await Promise.allSettled([
        radioDirectoryRequest(`/json/stations/search?${byName}`, signal).then(parseRadioStations),
        radioDirectoryRequest(`/json/stations/search?${byTag}`, signal).then(parseRadioStations),
      ]);
      if (nameResults.status === 'rejected' && tagResults.status === 'rejected') throw nameResults.reason;

      const terms = queryTerms(term);
      const byId = new Map<string, { station: RadioStation; score: number; index: number }>();
      const add = (stations: RadioStation[], fromTag: boolean) => {
        for (const station of stations) {
          if (byId.has(station.id)) continue;
          const score = scoreSearchItem({ title: station.name, subtitle: station.location, detail: station.tags }, terms);
          // Name hits must match the query. Tag hits came from the directory's own tag filter, so keep them.
          if (score === null && !fromTag) continue;
          byId.set(station.id, { station, score: score ?? 0, index: byId.size });
        }
      };
      if (nameResults.status === 'fulfilled') add(nameResults.value, false);
      if (tagResults.status === 'fulfilled') add(tagResults.value, true);

      return [...byId.values()]
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .map(entry => entry.station);
    },
  });
}
