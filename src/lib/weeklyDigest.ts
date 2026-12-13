import { accountStorageKey } from "@/lib/utils";

const STORAGE_KEY = "ostrify-weekly-digest-dismissed-v1";

/** Stable key for the Monday-start week containing `date`, for example "2026-12-07". */
export function digestWeekKey(date = new Date()): string {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const sinceMonday = (day.getDay() + 6) % 7;
  day.setDate(day.getDate() - sinceMonday);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

/** Whether this account has already dismissed the digest for the current week. */
export function isDigestDismissed(owner = "anonymous", date = new Date()): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(accountStorageKey(localStorage, STORAGE_KEY, owner)) === digestWeekKey(date);
  } catch {
    return false;
  }
}

/** Remember that the digest for the current week was dismissed. */
export function dismissDigest(owner = "anonymous", date = new Date()): void {
  try {
    localStorage.setItem(accountStorageKey(localStorage, STORAGE_KEY, owner), digestWeekKey(date));
  } catch {
    // Storage unavailable: the card may reappear, which is harmless.
  }
}
