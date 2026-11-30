import { useOctober } from '@/hooks/useOctober';
import { useCalendarMonth } from '@/hooks/useCalendarMonth';
import { useDecember } from '@/hooks/useDecember';
import { useValentines } from '@/hooks/useValentines';

/** True while one of the temporary seasonal looks is scheduled for the listener's calendar. */
export function useSeasonalThemeActive(): boolean {
  const isOctober = useOctober();
  const isNovember = useCalendarMonth(10);
  const isDecember = useDecember();
  const isValentines = useValentines();
  return isOctober || isNovember || isDecember || isValentines;
}
