import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Wire format for Ostrify's anonymous usage counts.
 *
 * This module is shared by the app, the Worker route and the moderator dashboard, so it must stay
 * free of DOM- and Worker-only APIs. A check-in says that one browser is active. It never says who
 * is using it: no name, Nostr key, IP address, track, page, playlist or query travels with it, and
 * nothing is published to Nostr.
 */

export const USAGE_CHECKIN_PATH = "/api/usage/check-in";
export const USAGE_FORGET_PATH = "/api/usage/forget";
export const USAGE_SUMMARY_PATH = "/api/usage/summary";

/**
 * Header through which the dashboard names the time zone of the moderator's device, so that the
 * Worker counts dates and hours in it. It is not part of the signed address of the request, so
 * one signed request still serves every refresh and a change of time zone.
 */
export const USAGE_TIME_ZONE_HEADER = "X-Ostrify-Time-Zone";

/** The zone the Worker counts in when the dashboard names none, or one its calendar does not know. */
export const USAGE_FALLBACK_TIME_ZONE = "UTC";

/** A time zone name as calendars give it, such as `America/New_York`, of at most 100 characters. */
export function isUsageTimeZoneName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 100 && /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value);
}

/**
 * The time zone of this device, as its calendar names it (such as `America/New_York`), and
 * undefined when it names none that is well-formed.
 */
export function usageDeviceTimeZone(): string | undefined {
  try {
    const zone: unknown = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isUsageTimeZoneName(zone) ? zone : undefined;
  } catch {
    return undefined;
  }
}

/** Largest body the Worker reads for a check-in or a forget request. A valid one is far smaller. */
export const USAGE_MAX_BODY_BYTES = 512;

/** A browser that checked in within this many seconds counts as online now. */
export const USAGE_ONLINE_WINDOW_SECONDS = 600;

/** Rows older than this are deleted by the Worker's daily cleanup. */
export const USAGE_RETENTION_DAYS = 90;

/**
 * A moderator's signed request (NIP-98) is accepted for this long. The dashboard asks the signer
 * once per window and reuses the signed request, so it rarely prompts.
 */
export const USAGE_AUTH_MAX_AGE_SECONDS = 12 * 60 * 60;
/**
 * Tolerance for a signer whose clock runs ahead of the server's. Without it, a moderator whose
 * computer clock is a few minutes fast could never read the totals.
 */
export const USAGE_AUTH_MAX_AHEAD_SECONDS = 10 * 60;

/** Day ranges the dashboard shows. The summary route answers for both at once. */
export const USAGE_RANGE_DAYS = [30, 90] as const;
export type UsageRangeDays = (typeof USAGE_RANGE_DAYS)[number];

/**
 * The two accounts allowed to read the totals. The Worker checks this list itself, so it is kept
 * here without imports, apart from the lists that gate the other moderator tools.
 */
export const USAGE_MODERATOR_PUBKEYS: readonly string[] = [
  "0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed",
  "266872954d8054eef7af09b06bc0b950f73da500553e192aa700532a4d94119a",
];

/** Where the app is running. The Worker cannot tell these apart on its own, so the app says. */
export const USAGE_PLATFORMS = ["web", "desktop", "android"] as const;
export type UsagePlatform = (typeof USAGE_PLATFORMS)[number];

/**
 * Broad areas of the app. A fixed list keeps check-ins to a few known words: the page, playlist,
 * track or profile someone has open is never sent.
 */
export const USAGE_SECTIONS = [
  "home",
  "search",
  "library",
  "rooms",
  "music",
  "podcasts",
  "audiobooks",
  "item",
  "profiles",
  "settings",
  "other",
] as const;
export type UsageSection = (typeof USAGE_SECTIONS)[number];

/** Everything a check-in carries. The random ID is replaced by its hash when it reaches the Worker. */
export interface UsageCheckIn {
  v: 1;
  /** 16 random bytes in hex, made up once per browser and unrelated to any account. */
  visitor: string;
  platform: UsagePlatform;
  section: UsageSection;
  signedIn: boolean;
  playing: boolean;
}

const CHECKIN_KEYS: readonly string[] = ["v", "visitor", "platform", "section", "signedIn", "playing"];
const FORGET_KEYS: readonly string[] = ["v", "visitor"];
const VISITOR_ID = /^[0-9a-f]{32}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `record` holds nothing beyond `keys`, so an unexpected field is refused, not stored. */
function hasOnlyKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}

/** True for a well-formed random browser ID: 16 bytes in hex. */
export function isUsageVisitorId(value: unknown): value is string {
  return typeof value === "string" && VISITOR_ID.test(value);
}

export function isUsagePlatform(value: unknown): value is UsagePlatform {
  return typeof value === "string" && (USAGE_PLATFORMS as readonly string[]).includes(value);
}

export function isUsageSection(value: unknown): value is UsageSection {
  return typeof value === "string" && (USAGE_SECTIONS as readonly string[]).includes(value);
}

/**
 * Reads a check-in from a request body. Anything that is not exactly the fields above, with the
 * expected types and values, is refused.
 */
export function parseUsageCheckIn(value: unknown): UsageCheckIn | undefined {
  if (!isRecord(value) || value.v !== 1 || !hasOnlyKeys(value, CHECKIN_KEYS)) return undefined;
  if (!isUsageVisitorId(value.visitor) || !isUsagePlatform(value.platform) || !isUsageSection(value.section)) return undefined;
  if (typeof value.signedIn !== "boolean" || typeof value.playing !== "boolean") return undefined;
  return {
    v: 1,
    visitor: value.visitor,
    platform: value.platform,
    section: value.section,
    signedIn: value.signedIn,
    playing: value.playing,
  };
}

/** Reads the body of a request to forget a browser. */
export function parseUsageForget(value: unknown): string | undefined {
  if (!isRecord(value) || value.v !== 1 || !hasOnlyKeys(value, FORGET_KEYS)) return undefined;
  return isUsageVisitorId(value.visitor) ? value.visitor : undefined;
}

/**
 * The form in which a random browser ID is stored. The Worker keeps this hash and never the ID
 * itself, so the stored rows cannot be matched back to a browser.
 */
export function usageVisitorHash(visitor: string): string {
  return bytesToHex(sha256(utf8ToBytes(`ostrify-usage-visitor:${visitor}`)));
}

/** Root paths of the areas a check-in may name. Anything not listed here falls to the rule below. */
const SECTION_ROOTS: Readonly<Record<string, UsageSection>> = {
  "/search": "search",
  "/rooms": "rooms",
  "/music": "music",
  "/wavlake": "music",
  "/radio": "music",
  "/local": "music",
  "/stream": "music",
  "/fresh-on-nostr": "music",
  "/category": "music",
  "/music-news": "music",
  "/tuniverse": "music",
  "/podcasts": "podcasts",
  "/audiobooks": "audiobooks",
  "/audio": "item",
  "/listen": "item",
  "/library": "library",
  "/liked": "library",
  "/saved-albums": "library",
  "/playlist": "library",
  "/ostrify-playlist": "library",
  "/podcast-library": "library",
  "/audiobook-library": "library",
  "/radio-favorites": "library",
  "/streams": "library",
  "/artists": "library",
  "/friends": "profiles",
  "/my-profile": "profiles",
  "/artist": "profiles",
  "/settings": "settings",
  "/pair": "settings",
};

/**
 * The broad area a page path belongs to. Only the first path segment is read, and an unlisted
 * single segment is the root NIP-19 route (a profile, note or event page).
 */
export function usageSectionForPath(pathname: string): UsageSection {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return "home";
  return SECTION_ROOTS[`/${segments[0]}`] ?? (segments.length === 1 ? "profiles" : "other");
}

/**
 * Tells the web app, the desktop app and the Android app apart. The desktop app adds
 * `Ostrify/<version>` or `Electron/<version>` to its user agent. The Android app is the only
 * Android browser that reports itself to Capacitor or carries the WebView's `wv` marker; Chrome on
 * an Android phone does neither and counts as the web app.
 */
export function detectUsagePlatform(userAgent: string, nativePlatform: string | undefined): UsagePlatform {
  if (/(?:Ostrify|Electron)\/\d/.test(userAgent)) return "desktop";
  if (nativePlatform === "android") return "android";
  if (/\bAndroid\b/.test(userAgent) && /;\s*wv\)/.test(userAgent)) return "android";
  return "web";
}

/** Visitors in a group, and how many of them were signed in or playing at any check-in. */
export interface UsageCounts {
  visitors: number;
  signedIn: number;
  playing: number;
}

/** One period beside the period before it. */
export interface UsagePeriodSummary {
  current: UsageCounts;
  /** Yesterday (whole day), the previous 7 days or the previous 30 days. */
  previous: UsageCounts;
  /**
   * Visitors with no day on record before the period began; the others in the period were seen
   * before. "Before" reaches back only as far as the kept records, at most 90 days.
   */
  firstSeen: number;
}

export interface UsageDayPoint extends UsageCounts {
  /** Calendar date in the time zone of the summary, `YYYY-MM-DD`. */
  day: string;
}

export interface UsageBreakdown {
  value: string;
  visitors: number;
}

/** The breakdowns of one day range. A browser counts in every group it was seen in. */
export interface UsageRangeSummary {
  /** Visitors over the whole range. */
  total: UsageCounts;
  platforms: UsageBreakdown[];
  sections: UsageBreakdown[];
  /** The countries with the most visitors, at most fifteen. */
  countries: UsageBreakdown[];
}

/**
 * Answer of the summary route. One address answers for both ranges, so one signed moderator
 * request opens the whole dashboard. Every count is of browsers, and every date and hour is
 * counted in the time zone the answer names.
 */
export interface UsageSummary {
  /** 2, since dates and hours are counted in the time zone of the moderator's device. */
  v: 2;
  /** When the Worker built the answer, in seconds. */
  generatedAt: number;
  /**
   * The time zone in which every date and hour below is counted, such as `America/New_York`: the
   * one the dashboard named in its request, or `UTC` when it named none that the Worker could
   * use. The dashboard compares this with the zone it named.
   */
  timeZone: string;
  /** When the next date begins in that zone, in seconds. On most nights that is its midnight. */
  nextDayStartsAt: number;
  /** The hour of the clock in that zone at `generatedAt`, from 0 to 23. */
  currentHour: number;
  onlineWindowSeconds: number;
  retentionDays: number;
  online: UsageCounts;
  /** Today so far, beside yesterday as a whole day. */
  today: UsagePeriodSummary;
  /** The last 7 days including today, beside the 7 days before them. */
  week: UsagePeriodSummary;
  /** The last 30 days including today, beside the 30 days before them. */
  month: UsagePeriodSummary;
  /** One point per date of the last 90 days, ending today. The 30-day chart is its last 30 points. */
  days: UsageDayPoint[];
  /**
   * 24 counts for today so far, by hour of the clock from 0 to 23 in `timeZone`. An hour over
   * which the clocks moved forward, so that it never came, has none.
   */
  hoursToday: number[];
  ranges: Record<UsageRangeDays, UsageRangeSummary>;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function readCounts(value: unknown): UsageCounts | undefined {
  if (!isRecord(value)) return undefined;
  const visitors = count(value.visitors);
  const signedIn = count(value.signedIn);
  const playing = count(value.playing);
  return visitors === undefined || signedIn === undefined || playing === undefined
    ? undefined
    : { visitors, signedIn, playing };
}

function readPeriod(value: unknown): UsagePeriodSummary | undefined {
  if (!isRecord(value)) return undefined;
  const current = readCounts(value.current);
  const previous = readCounts(value.previous);
  const firstSeen = count(value.firstSeen);
  return !current || !previous || firstSeen === undefined ? undefined : { current, previous, firstSeen };
}

function readBreakdown(value: unknown): UsageBreakdown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: UsageBreakdown[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.value !== "string" || !entry.value) return undefined;
    const visitors = count(entry.visitors);
    if (visitors === undefined) return undefined;
    items.push({ value: entry.value, visitors });
  }
  return items;
}

function readDays(value: unknown): UsageDayPoint[] | undefined {
  // The Worker sends one point for each of the last 90 days, with none left out.
  if (!Array.isArray(value) || value.length !== 90) return undefined;
  const days: UsageDayPoint[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.day)) return undefined;
    const counts = readCounts(entry);
    if (!counts) return undefined;
    days.push({ day: entry.day, ...counts });
  }
  return days;
}

function readRange(value: unknown): UsageRangeSummary | undefined {
  if (!isRecord(value)) return undefined;
  const total = readCounts(value.total);
  const platforms = readBreakdown(value.platforms);
  const sections = readBreakdown(value.sections);
  const countries = readBreakdown(value.countries);
  return !total || !platforms || !sections || !countries ? undefined : { total, platforms, sections, countries };
}

/** 0 to 23 for the hour of the clock in an answer, and undefined for anything else. */
function readClockHour(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 23 ? value : undefined;
}

function readHours(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length !== 24) return undefined;
  const hours: number[] = [];
  for (const hour of value) {
    const visitors = count(hour);
    if (visitors === undefined) return undefined;
    hours.push(visitors);
  }
  return hours;
}

/**
 * Checks the Worker's answer before the dashboard shows it, so a malformed answer is reported as
 * an error instead of reaching the page.
 */
export function parseUsageSummary(value: unknown): UsageSummary | undefined {
  if (!isRecord(value) || value.v !== 2) return undefined;
  const generatedAt = count(value.generatedAt);
  const timeZone = isUsageTimeZoneName(value.timeZone) ? value.timeZone : undefined;
  const nextDayStartsAt = count(value.nextDayStartsAt);
  const currentHour = readClockHour(value.currentHour);
  const onlineWindowSeconds = count(value.onlineWindowSeconds);
  const retentionDays = count(value.retentionDays);
  const online = readCounts(value.online);
  const today = readPeriod(value.today);
  const week = readPeriod(value.week);
  const month = readPeriod(value.month);
  const days = readDays(value.days);
  const hoursToday = readHours(value.hoursToday);
  let ranges: Record<UsageRangeDays, UsageRangeSummary> | undefined;
  if (isRecord(value.ranges)) {
    const monthRange = readRange(value.ranges[30]);
    const quarterRange = readRange(value.ranges[90]);
    if (monthRange && quarterRange) ranges = { 30: monthRange, 90: quarterRange };
  }
  if (
    generatedAt === undefined || timeZone === undefined || nextDayStartsAt === undefined || currentHour === undefined
    || onlineWindowSeconds === undefined || retentionDays === undefined
    || !online || !today || !week || !month || !days || !hoursToday || !ranges
  ) {
    return undefined;
  }
  return {
    v: 2,
    generatedAt,
    timeZone,
    nextDayStartsAt,
    currentHour,
    onlineWindowSeconds,
    retentionDays,
    online,
    today,
    week,
    month,
    days,
    hoursToday,
    ranges,
  };
}

/** Day `offset` days from a calendar date `YYYY-MM-DD`, as another such date. */
export function usageDayOffset(day: string, offset: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + offset)).toISOString().slice(0, 10);
}

/** The UTC date of a time in seconds. */
export function usageDayOf(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().slice(0, 10);
}
