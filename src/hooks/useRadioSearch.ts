import { useQuery } from '@tanstack/react-query';
import type { RadioStation } from '@/hooks/useRadioFavorites';
import { parseRadioStations, radioDirectoryRequest } from '@/lib/radio';

const SEARCH_LIMIT = 12;

/** Search live Radio Browser stations by name. Disabled until the query has at least 2 characters. */
export function useRadioSearch(query: string) {
  const term = query.trim();
  return useQuery<RadioStation[]>({
    queryKey: ['radio-browser', 'search', term.toLocaleLowerCase()],
    enabled: term.length >= 2,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ name: term, hidebroken: 'true', is_https: 'true', order: 'clickcount', reverse: 'true', limit: String(SEARCH_LIMIT) });
      return parseRadioStations(await radioDirectoryRequest(`/json/stations/search?${params}`, signal));
    },
  });
}
