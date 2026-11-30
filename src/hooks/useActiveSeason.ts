import { useEffect, useState } from 'react';
import type { Season } from '@/lib/colorThemes';

const SEASONS: Season[] = ['october', 'november', 'december', 'valentines'];

function readSeason(): Season | null {
  if (typeof document === 'undefined') return null;
  const classes = document.documentElement.classList;
  return SEASONS.find((season) => classes.contains(season)) ?? null;
}

/**
 * The seasonal look currently applied to the page, whether from the calendar or a purchased holiday theme.
 * Logos and greetings use this so their artwork matches the theme.
 */
export function useActiveSeason(): Season | null {
  const [season, setSeason] = useState<Season | null>(readSeason);

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setSeason(readSeason()));
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    setSeason(readSeason());
    return () => observer.disconnect();
  }, []);

  return season;
}
