/** Browsers that have not sent their state in this many days are listed behind a toggle. */
export const DEVICE_LIST_MAX_AGE_DAYS = 30;

const SECONDS_PER_DAY = 24 * 60 * 60;

/** Split browser sync entries into recent ones and ones older than the cutoff. Order is kept. */
export function partitionByAge<T extends { createdAt: number }>(
  entries: T[],
  nowSeconds: number,
  maxAgeDays: number = DEVICE_LIST_MAX_AGE_DAYS,
): { recent: T[]; older: T[] } {
  const cutoff = nowSeconds - maxAgeDays * SECONDS_PER_DAY;
  const recent: T[] = [];
  const older: T[] = [];
  for (const entry of entries) {
    if (entry.createdAt >= cutoff) recent.push(entry);
    else older.push(entry);
  }
  return { recent, older };
}
