import { NIP98, type NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools/pure";
import { isAllowedDeviceSignalOrigin } from "./src/lib/deviceSignalProtocol";
import {
  USAGE_AUTH_MAX_AGE_SECONDS,
  USAGE_AUTH_MAX_AHEAD_SECONDS,
  USAGE_CHECKIN_PATH,
  USAGE_FALLBACK_TIME_ZONE,
  USAGE_FORGET_PATH,
  USAGE_MAX_BODY_BYTES,
  USAGE_MODERATOR_PUBKEYS,
  USAGE_ONLINE_WINDOW_SECONDS,
  USAGE_RETENTION_DAYS,
  USAGE_SUMMARY_PATH,
  USAGE_TIME_ZONE_HEADER,
  isUsageTimeZoneName,
  parseUsageCheckIn,
  parseUsageForget,
  usageDayOffset,
  usageDayOf,
  usageVisitorHash,
  type UsageBreakdown,
  type UsageCheckIn,
  type UsageCounts,
  type UsageDayPoint,
  type UsagePeriodSummary,
  type UsageRangeDays,
  type UsageRangeSummary,
  type UsageSummary,
} from "./src/lib/usageProtocol";

/**
 * Anonymous usage counts: the Worker routes and the Cloudflare D1 tables behind them.
 *
 * Each open app checks in every few minutes (see `src/lib/usageProtocol.ts` for what a check-in
 * may contain). The Worker replaces the browser's random ID with a hash, adds the country of the
 * connection, which is the only thing it reads from Cloudflare's request data, and keeps one row
 * per browser and whole hour. Rows are deleted after 90 days.
 *
 * Rows are kept by the hour and not by the day because the dates are counted in the time zone of
 * the moderator who reads the totals, and every zone cuts the hours differently. Only a moderator
 * can read the totals, and that request carries a NIP-98 event signed by one of the moderator
 * accounts.
 */

/** The part of the D1 binding these routes use. */
interface UsageRow {
  [column: string]: unknown;
}

interface UsageStatement {
  bind(...values: (string | number | null)[]): UsageStatement;
  run(): Promise<unknown>;
  all(): Promise<{ results: UsageRow[] }>;
}

export interface UsageDatabase {
  prepare(query: string): UsageStatement;
  batch(statements: UsageStatement[]): Promise<{ results: UsageRow[] }[]>;
}

export interface UsageEnv {
  /** Binding to the `ostrify-usage` D1 database. Unset in local development and tests. */
  USAGE_DB?: UsageDatabase;
}

const SECOND_MS = 1000;
const HOUR_SECONDS = 3600;
const DAY_SECONDS = 24 * HOUR_SECONDS;
const DAY_MS = DAY_SECONDS * SECOND_MS;

/** Whole hours since the epoch. Check-ins are stamped with the Worker's clock, so never negative. */
function hourOf(seconds: number): number {
  return Math.floor(seconds / HOUR_SECONDS);
}

/*
 * `hour` comes first in both primary keys, because nearly every read is a range of hours. The
 * indexes that start with `visitor` serve the two lookups by browser: "seen before this hour" and
 * forgetting a browser that turned reporting off.
 */
const SCHEMA: readonly string[] = [
  // `signed_in` and `playing` stay set once a browser said so in that hour. `last_signed_in` and
  // `last_playing` hold what its latest check-in in that hour said, for the "online now" figure.
  `CREATE TABLE IF NOT EXISTS usage_hours (
    hour INTEGER NOT NULL,
    visitor TEXT NOT NULL,
    last_seen_at INTEGER NOT NULL,
    signed_in INTEGER NOT NULL DEFAULT 0,
    playing INTEGER NOT NULL DEFAULT 0,
    last_signed_in INTEGER NOT NULL DEFAULT 0,
    last_playing INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, visitor)
  )`,
  // One row per browser, hour and value, for the breakdowns. A browser that moves between areas
  // during an hour gets a row for each.
  `CREATE TABLE IF NOT EXISTS usage_hour_facets (
    hour INTEGER NOT NULL,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    visitor TEXT NOT NULL,
    PRIMARY KEY (hour, kind, value, visitor)
  )`,
  "CREATE INDEX IF NOT EXISTS usage_hours_by_visitor ON usage_hours (visitor, hour)",
  "CREATE INDEX IF NOT EXISTS usage_hour_facets_by_visitor ON usage_hour_facets (visitor, hour)",
];

const DAY_TABLES_LEFT_SQL = `SELECT COUNT(*) AS tables FROM sqlite_master
  WHERE type = 'table' AND name IN ('usage_daily', 'usage_hourly', 'usage_facets')`;

/**
 * Moves the rows of the first layout of these tables, which were keyed by UTC date, into the
 * tables keyed by hour, and drops the old tables.
 *
 * The old layout kept a browser's facts per date and not per hour, so they are placed in the hour
 * of its latest check-in of that date. The other hours of the date in which it was seen are kept
 * as hours without facts, and its groups are kept in the hour of its latest check-in.
 *
 * This runs the first time this version of the Worker touches a database. It runs again in the
 * daily cleanup if rows have reached the old tables since, which can happen for a moment while a
 * new version of the Worker spreads. Such a row brings its facts and its time into the hour row
 * that is already kept, and never moves one back.
 */
async function carryOverDateRows(db: UsageDatabase): Promise<void> {
  const left = await db.prepare(DAY_TABLES_LEFT_SQL).all();
  if (numberOf(left.results[0], "tables") === 0) return;
  try {
    await db.batch([
      // The rule of a later check-in in an hour: the time moves forward, a fact that was true
      // stays true, and the latest answers are those of the latest time. `WHERE true` keeps
      // SQLite from reading the `ON` that follows as part of the SELECT.
      db.prepare(`INSERT INTO usage_hours (hour, visitor, last_seen_at, signed_in, playing, last_signed_in, last_playing)
        SELECT CAST(last_seen_at / 3600 AS INTEGER), visitor, last_seen_at, signed_in, playing, last_signed_in, last_playing
        FROM usage_daily WHERE true
        ON CONFLICT (hour, visitor) DO UPDATE SET last_seen_at = MAX(last_seen_at, excluded.last_seen_at),
          signed_in = MAX(signed_in, excluded.signed_in), playing = MAX(playing, excluded.playing),
          last_signed_in = CASE WHEN excluded.last_seen_at >= last_seen_at THEN excluded.last_signed_in ELSE last_signed_in END,
          last_playing = CASE WHEN excluded.last_seen_at >= last_seen_at THEN excluded.last_playing ELSE last_playing END`),
      db.prepare(`INSERT OR IGNORE INTO usage_hours (hour, visitor, last_seen_at, signed_in, playing, last_signed_in, last_playing)
        SELECT CAST(strftime('%s', day || ' 00:00:00') AS INTEGER) / 3600 + hour, visitor,
          CAST(strftime('%s', day || ' 00:00:00') AS INTEGER) + hour * 3600, 0, 0, 0, 0
        FROM usage_hourly`),
      db.prepare(`INSERT OR IGNORE INTO usage_hour_facets (hour, kind, value, visitor)
        SELECT CAST(d.last_seen_at / 3600 AS INTEGER), f.kind, f.value, f.visitor
        FROM usage_facets f JOIN usage_daily d ON d.visitor = f.visitor AND d.day = f.day`),
      db.prepare("DROP TABLE IF EXISTS usage_daily"),
      db.prepare("DROP TABLE IF EXISTS usage_hourly"),
      db.prepare("DROP TABLE IF EXISTS usage_facets"),
    ]);
  } catch (error) {
    // Another Worker instance may have moved the rows and dropped the old tables in the meantime.
    const remaining = await db.prepare(DAY_TABLES_LEFT_SQL).all();
    if (numberOf(remaining.results[0], "tables") === 0) return;
    throw error;
  }
}

/** The tables are created by the Worker on first use, so no migration step is needed. */
const schemaReady = new WeakMap<UsageDatabase, Promise<void>>();

function ensureSchema(db: UsageDatabase): Promise<void> {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = (async () => {
      for (const statement of SCHEMA) await db.prepare(statement).run();
      await carryOverDateRows(db);
    })().catch((error: unknown) => {
      // A failed attempt is retried by the next request instead of staying cached.
      schemaReady.delete(db);
      throw error;
    });
    schemaReady.set(db, ready);
  }
  return ready;
}

function usageJson(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // Totals change every minute and belong to one moderator, so nothing here is cached.
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

/**
 * Reads a request body up to the size limit and no further. A larger body, declared or actual,
 * is refused without being read to the end.
 */
async function readSmallBody(request: Request): Promise<string | undefined> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d{1,9}$/.test(declared) || Number(declared) > USAGE_MAX_BODY_BYTES)) return undefined;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > USAGE_MAX_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** The country of the connection, or empty when Cloudflare did not provide one. */
function requestCountry(request: Request): string {
  const cf = (request as Request & { cf?: { country?: unknown } }).cf;
  return typeof cf?.country === "string" && /^[A-Z]{2}$/.test(cf.country) ? cf.country : "";
}

function numberOf(row: UsageRow | undefined, column: string): number {
  const value = row?.[column];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function readCounts(row: UsageRow | undefined): UsageCounts {
  return { visitors: numberOf(row, "visitors"), signedIn: numberOf(row, "signedIn"), playing: numberOf(row, "playing") };
}

function readBreakdown(rows: UsageRow[], column: string): UsageBreakdown[] {
  return rows.map((row) => ({ value: String(row[column]), visitors: numberOf(row, "visitors") }));
}

async function recordCheckIn(db: UsageDatabase, checkIn: UsageCheckIn, country: string, now: number): Promise<void> {
  await ensureSchema(db);
  const hour = hourOf(now);
  const visitor = usageVisitorHash(checkIn.visitor);
  const statements: UsageStatement[] = [
    // One row per browser and hour. Later check-ins in the hour move the "last seen" time forward
    // and replace the latest check-in's answers, while a fact that was true at any check-in of the
    // hour stays true for the hour.
    db.prepare(`INSERT INTO usage_hours (hour, visitor, last_seen_at, signed_in, playing, last_signed_in, last_playing)
      VALUES (?1, ?2, ?3, ?4, ?5, ?4, ?5)
      ON CONFLICT (hour, visitor) DO UPDATE SET last_seen_at = excluded.last_seen_at,
        last_signed_in = excluded.last_signed_in, last_playing = excluded.last_playing,
        signed_in = MAX(signed_in, excluded.signed_in), playing = MAX(playing, excluded.playing)`)
      .bind(hour, visitor, now, checkIn.signedIn ? 1 : 0, checkIn.playing ? 1 : 0),
    db.prepare("INSERT OR IGNORE INTO usage_hour_facets (hour, kind, value, visitor) VALUES (?1, 'platform', ?2, ?3)")
      .bind(hour, checkIn.platform, visitor),
    db.prepare("INSERT OR IGNORE INTO usage_hour_facets (hour, kind, value, visitor) VALUES (?1, 'section', ?2, ?3)")
      .bind(hour, checkIn.section, visitor),
  ];
  if (country) {
    statements.push(db.prepare("INSERT OR IGNORE INTO usage_hour_facets (hour, kind, value, visitor) VALUES (?1, 'country', ?2, ?3)")
      .bind(hour, country, visitor));
  }
  await db.batch(statements);
}

/** Removes every row of one browser, when it turns reporting off. */
async function forgetVisitor(db: UsageDatabase, visitorId: string): Promise<void> {
  await ensureSchema(db);
  const visitor = usageVisitorHash(visitorId);
  await db.batch([
    db.prepare("DELETE FROM usage_hours WHERE visitor = ?1").bind(visitor),
    db.prepare("DELETE FROM usage_hour_facets WHERE visitor = ?1").bind(visitor),
  ]);
}

/** What a moment's clock reads in one time zone, to the second. */
interface WallClock {
  year: number;
  month: number;
  date: number;
  hour: number;
  minute: number;
  second: number;
}

/*
 * Reading clocks is the only cost of working out a zone's dates, so formatters, date starts and
 * hour places are all kept between requests by each Worker instance. Each cache is cleared when
 * it grows past its bound, which takes a zone used daily several years to reach.
 */
const clockFormatters = new Map<string, Intl.DateTimeFormat>();
const MAX_CACHED_ZONES = 32;
const dayStartCache = new Map<string, number>();
const MAX_CACHED_DAY_STARTS = 40_000;
const hourPlaceCache = new Map<string, number>();
const MAX_CACHED_HOUR_PLACES = 50_000;

function clockFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = clockFormatters.get(zone);
  if (!formatter) {
    if (clockFormatters.size >= MAX_CACHED_ZONES) clockFormatters.clear();
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    clockFormatters.set(zone, formatter);
  }
  return formatter;
}

function wallClock(zone: string, ms: number): WallClock {
  const values: Record<string, string> = {};
  for (const part of clockFormatter(zone).formatToParts(new Date(ms))) values[part.type] = part.value;
  const read = (type: string): number => Number(values[type] ?? 0);
  // Some calendars name the first hour of a date `24` instead of `0`. Both mean midnight.
  return { year: read("year"), month: read("month"), date: read("day"), hour: read("hour") % 24, minute: read("minute"), second: read("second") };
}

/** `2027-01-02` for a clock's calendar date. */
function dateOf(clock: WallClock): string {
  return `${clock.year}-${String(clock.month).padStart(2, "0")}-${String(clock.date).padStart(2, "0")}`;
}

function isMidnight(clock: WallClock): boolean {
  return clock.hour === 0 && clock.minute === 0 && clock.second === 0;
}

/** A zone's offset from UTC at a moment, in milliseconds, as read off the clock at that moment. */
function zoneOffsetMs(clock: WallClock, ms: number): number {
  const asUtc = Date.UTC(clock.year, clock.month - 1, clock.date, clock.hour, clock.minute, clock.second);
  // Zone offsets are whole numbers of minutes.
  return Math.round((asUtc - ms) / 60_000) * 60_000;
}

/**
 * The first moment of a calendar date in a zone, in milliseconds, starting from a guess.
 *
 * That moment is usually midnight. Where clocks move over midnight it can be another time: in
 * Santiago, the 6th of September 2026 begins at 01:00, because the clocks jumped from 23:59:59 to
 * 01:00:00, and the 5th of April 2026 begins at its second midnight, because the first one was
 * followed by a jump back to 23:00 of the day before. The clock at the exact moment of a change
 * already reads the new time, so a date is one unbroken run of moments, and a guess is the date's
 * first moment when its clock reads 00:00:00 on that date, or when the second before it is still
 * on the day before.
 */
function localDayStartMs(zone: string, year: number, month: number, date: number, guess: number): number {
  const civilMidnight = Date.UTC(year, month - 1, date);
  const onDate = (clock: WallClock): boolean => clock.year === year && clock.month === month && clock.date === date;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const clock = wallClock(zone, guess);
    if (onDate(clock)) {
      if (isMidnight(clock)) return guess;
      if (!onDate(wallClock(zone, guess - SECOND_MS))) return guess;
    }
    // The offset in effect at the guess gives a better one, unless the guess was made with it.
    const next = civilMidnight - zoneOffsetMs(clock, guess);
    if (next === guess) break;
    guess = next;
  }
  return findDayStartByStepping(zone, civilMidnight, onDate);
}

/** For a date whose start the estimates missed: walks forward in half hours from a moment that is still the day before in every zone, then to the second. */
function findDayStartByStepping(zone: string, civilMidnight: number, onDate: (clock: WallClock) => boolean): number {
  // No zone is more than 14 hours ahead of UTC. No zone is more than 12 hours behind it, so the
  // date has begun by 54 steps at the latest.
  let inside = civilMidnight - 15 * HOUR_SECONDS * SECOND_MS;
  for (let step = 0; step < 64 && !onDate(wallClock(zone, inside)); step += 1) inside += DAY_MS / 48;
  let before = inside - DAY_MS / 48;
  while (inside - before > SECOND_MS) {
    const middle = Math.floor((before + inside) / (2 * SECOND_MS)) * SECOND_MS;
    if (onDate(wallClock(zone, middle))) inside = middle;
    else before = middle;
  }
  return inside;
}

/** The first moment of a calendar date in a zone, in seconds since the epoch. */
function localDayStart(zone: string, day: string): number {
  const key = `${zone}\n${day}`;
  const cached = dayStartCache.get(key);
  if (cached !== undefined) return cached;
  const [year, month, date] = day.split("-").map(Number);
  const start = Math.floor(localDayStartMs(zone, year, month, date, Date.UTC(year, month - 1, date)) / SECOND_MS);
  if (dayStartCache.size >= MAX_CACHED_DAY_STARTS) dayStartCache.clear();
  dayStartCache.set(key, start);
  return start;
}

/**
 * The hour of the clock, from 0 to 23, at which a whole hour begins in a zone. Where the zone's
 * offset is not a whole number of hours, an hour of the clock holds parts of two whole hours and
 * takes the one that begins inside it.
 */
function hourPlace(zone: string, hour: number): number {
  const key = `${zone}\n${hour}`;
  const cached = hourPlaceCache.get(key);
  if (cached !== undefined) return cached;
  const clock = wallClock(zone, hour * HOUR_SECONDS * SECOND_MS);
  const place = Math.floor((clock.hour * 60 + clock.minute) / 60);
  if (hourPlaceCache.size >= MAX_CACHED_HOUR_PLACES) hourPlaceCache.clear();
  hourPlaceCache.set(key, place);
  return place;
}

/** The dates of the last 90 days in a zone, ending with its current date, and where each one's hours begin. */
interface ZoneCalendar {
  days: string[];
  /**
   * For each date, the first whole hour that begins within it, counted from the epoch. An hour
   * belongs to the date in which it begins, so a date's hours run from its start up to the next
   * date's start. Where midnight does not fall on the hour, as in India, a date therefore begins
   * at the next whole hour, up to 45 minutes after midnight.
   */
  dayStarts: number[];
  nowHour: number;
}

function zoneCalendar(zone: string, now: number): ZoneCalendar {
  const today = dateOf(wallClock(zone, now * SECOND_MS));
  const days: string[] = [];
  const dayStarts: number[] = [];
  // The first date is estimated from 00:00 UTC of its own. Each next one is guessed at a day
  // after the one before it, which holds on every date but the few a year on which clocks change.
  let guessMs: number | undefined;
  for (let daysAgo = USAGE_RETENTION_DAYS - 1; daysAgo >= 0; daysAgo -= 1) {
    const day = usageDayOffset(today, -daysAgo);
    const [year, month, date] = day.split("-").map(Number);
    const key = `${zone}\n${day}`;
    let start = dayStartCache.get(key);
    if (start === undefined) {
      start = Math.floor(localDayStartMs(zone, year, month, date, guessMs ?? Date.UTC(year, month - 1, date)) / SECOND_MS);
      if (dayStartCache.size >= MAX_CACHED_DAY_STARTS) dayStartCache.clear();
      dayStartCache.set(key, start);
    }
    days.push(day);
    dayStarts.push(Math.ceil(start / HOUR_SECONDS));
    guessMs = (start + DAY_SECONDS) * SECOND_MS;
  }
  return { days, dayStarts, nowHour: hourOf(now) };
}

const PERIOD_SQL = `SELECT
  COUNT(DISTINCT visitor) AS visitors,
  COUNT(DISTINCT CASE WHEN signed_in = 1 THEN visitor END) AS signedIn,
  COUNT(DISTINCT CASE WHEN playing = 1 THEN visitor END) AS playing
  FROM usage_hours WHERE hour BETWEEN ?1 AND ?2`;

const FIRST_SEEN_SQL = `SELECT COUNT(DISTINCT d.visitor) AS visitors
  FROM usage_hours d
  WHERE d.hour BETWEEN ?1 AND ?2
    AND NOT EXISTS (SELECT 1 FROM usage_hours e WHERE e.visitor = d.visitor AND e.hour < ?1)`;

const FACETS_SQL = `SELECT value, COUNT(DISTINCT visitor) AS visitors FROM usage_hour_facets
  WHERE hour BETWEEN ?1 AND ?2 AND kind = ?3 AND value <> '' GROUP BY value ORDER BY visitors DESC, value`;

/**
 * A `CASE` that names the date, counting from 0, in which each hour begins. The boundaries are
 * the first hours of the following dates, so one value fewer than there are dates is bound, and
 * the 90 dates shown stay within D1's limit of 100 bound values per query.
 */
function hourDateCase(dates: number): string {
  const parts: string[] = [];
  for (let index = 1; index < dates; index += 1) parts.push(`WHEN hour < ?${index + 1} THEN ${index - 1}`);
  return `CASE ${parts.join(" ")} ELSE ${dates - 1} END`;
}

const DAYS_BY_HOUR_SQL = `SELECT ${hourDateCase(USAGE_RETENTION_DAYS)} AS dateIndex,
  COUNT(DISTINCT visitor) AS visitors,
  COUNT(DISTINCT CASE WHEN signed_in = 1 THEN visitor END) AS signedIn,
  COUNT(DISTINCT CASE WHEN playing = 1 THEN visitor END) AS playing
  FROM usage_hours WHERE hour >= ?1 GROUP BY dateIndex ORDER BY dateIndex`;

function readPeriod(current: UsageRow | undefined, previous: UsageRow | undefined, firstSeen: UsageRow | undefined): UsagePeriodSummary {
  return { current: readCounts(current), previous: readCounts(previous), firstSeen: numberOf(firstSeen, "visitors") };
}

function readRange(total: UsageRow | undefined, platforms: UsageRow[], sections: UsageRow[], countries: UsageRow[]): UsageRangeSummary {
  return {
    total: readCounts(total),
    platforms: readBreakdown(platforms, "value"),
    sections: readBreakdown(sections, "value"),
    countries: readBreakdown(countries, "value"),
  };
}

/**
 * Builds the totals a moderator sees, for both day ranges at once. `now` is the Worker's clock,
 * in seconds, and `zone` the time zone in which the dates and hours are counted.
 */
export async function readUsageSummary(db: UsageDatabase, now: number, zone: string): Promise<UsageSummary> {
  await ensureSchema(db);
  const { days, dayStarts, nowHour } = zoneCalendar(zone, now);
  const today = USAGE_RETENTION_DAYS - 1;
  /** The first and last whole hours of the date that is `daysAgo` days before today. */
  const hoursOfDate = (daysAgo: number): [number, number] =>
    daysAgo === 0 ? [dayStarts[today], nowHour] : [dayStarts[today - daysAgo], dayStarts[today - daysAgo + 1] - 1];
  /** The hours from the start of the date `from` days before today to the end of the date `to` days before it. */
  const hoursOfDates = (from: number, to: number): [number, number] => [dayStarts[today - from], hoursOfDate(to)[1]];

  // Each whole hour of today so far, beside the hour of the clock at which it begins. Where the
  // clocks moved back, two whole hours begin in the same hour of the clock and are counted as one.
  // Where midnight is not on the hour, the first half hour of a date holds no whole hour yet; the
  // date's first hour is listed in its place, where no row can be yet.
  const started: string[] = [];
  const startedValues: number[] = [];
  for (let hour = dayStarts[today]; hour <= nowHour; hour += 1) {
    started.push(`(?${startedValues.length + 1}, ?${startedValues.length + 2})`);
    startedValues.push(hourPlace(zone, hour), hour);
  }
  if (started.length === 0) {
    started.push("(?1, ?2)");
    startedValues.push(hourPlace(zone, dayStarts[today]), dayStarts[today]);
  }

  const results = (await db.batch([
    // Active in the last ten minutes, as their latest check-in described them. A check-in in that
    // window lies in an hour at or after the one in which the window begins, so only those are read.
    db.prepare(`SELECT
      COUNT(DISTINCT visitor) AS visitors,
      COUNT(DISTINCT CASE WHEN last_signed_in = 1 THEN visitor END) AS signedIn,
      COUNT(DISTINCT CASE WHEN last_playing = 1 THEN visitor END) AS playing
      FROM usage_hours WHERE hour >= ?1 AND last_seen_at >= ?2`).bind(hourOf(now - USAGE_ONLINE_WINDOW_SECONDS), now - USAGE_ONLINE_WINDOW_SECONDS),
    // Today so far, beside yesterday as a whole day, and the browsers seen for the first time today.
    db.prepare(PERIOD_SQL).bind(...hoursOfDate(0)),
    db.prepare(PERIOD_SQL).bind(...hoursOfDate(1)),
    db.prepare(FIRST_SEEN_SQL).bind(...hoursOfDate(0)),
    // The last 7 days including today, beside the 7 days before them.
    db.prepare(PERIOD_SQL).bind(...hoursOfDates(6, 0)),
    db.prepare(FIRST_SEEN_SQL).bind(...hoursOfDates(6, 0)),
    db.prepare(PERIOD_SQL).bind(...hoursOfDates(13, 7)),
    // The last 30 days including today, beside the 30 days before them.
    db.prepare(PERIOD_SQL).bind(...hoursOfDates(29, 0)),
    db.prepare(FIRST_SEEN_SQL).bind(...hoursOfDates(29, 0)),
    db.prepare(PERIOD_SQL).bind(...hoursOfDates(59, 30)),
    // The last 90 days including today, one row per date for the charts and one for the range.
    db.prepare(PERIOD_SQL).bind(...hoursOfDates(89, 0)),
    db.prepare(DAYS_BY_HOUR_SQL).bind(...dayStarts),
    db.prepare(`WITH started(slot, hour) AS (VALUES ${started.join(", ")})
      SELECT started.slot AS slot, COUNT(DISTINCT usage_hours.visitor) AS visitors
      FROM started LEFT JOIN usage_hours ON usage_hours.hour = started.hour
      GROUP BY started.slot ORDER BY started.slot`).bind(...startedValues),
    db.prepare(FACETS_SQL).bind(...hoursOfDates(29, 0), "platform"),
    db.prepare(FACETS_SQL).bind(...hoursOfDates(29, 0), "section"),
    db.prepare(`${FACETS_SQL} LIMIT 15`).bind(...hoursOfDates(29, 0), "country"),
    db.prepare(FACETS_SQL).bind(...hoursOfDates(89, 0), "platform"),
    db.prepare(FACETS_SQL).bind(...hoursOfDates(89, 0), "section"),
    db.prepare(`${FACETS_SQL} LIMIT 15`).bind(...hoursOfDates(89, 0), "country"),
  ])).map((result) => result.results);
  const first = (rows: UsageRow[]): UsageRow | undefined => rows[0];

  const dayPoints: UsageDayPoint[] = [];
  const byDate = new Map(results[11].map((row) => [numberOf(row, "dateIndex"), row]));
  for (const [index, day] of days.entries()) {
    dayPoints.push({ day, ...readCounts(byDate.get(index)) });
  }

  const hoursToday: number[] = new Array<number>(24).fill(0);
  for (const row of results[12]) {
    const place = numberOf(row, "slot");
    if (place < 24) hoursToday[place] = numberOf(row, "visitors");
  }

  const ranges: Record<UsageRangeDays, UsageRangeSummary> = {
    30: readRange(first(results[10]), results[13], results[14], results[15]),
    90: readRange(first(results[10]), results[16], results[17], results[18]),
  };

  return {
    v: 2,
    generatedAt: now,
    timeZone: zone,
    nextDayStartsAt: localDayStart(zone, usageDayOffset(days[today], 1)),
    currentHour: hourPlace(zone, nowHour),
    onlineWindowSeconds: USAGE_ONLINE_WINDOW_SECONDS,
    retentionDays: USAGE_RETENTION_DAYS,
    online: readCounts(first(results[0])),
    today: readPeriod(first(results[1]), first(results[2]), first(results[3])),
    week: readPeriod(first(results[4]), first(results[6]), first(results[5])),
    month: readPeriod(first(results[7]), first(results[9]), first(results[8])),
    days: dayPoints,
    hoursToday,
    ranges,
  };
}

/**
 * The zone the totals are counted in: the one the dashboard names in its request, when the
 * runtime's calendar knows it, and otherwise UTC. The name serves this answer alone and is not
 * stored.
 */
function requestTimeZone(request: Request): string {
  const name = request.headers.get(USAGE_TIME_ZONE_HEADER);
  if (!isUsageTimeZoneName(name)) return USAGE_FALLBACK_TIME_ZONE;
  // Making the calendar of a zone the runtime does not know throws.
  try {
    clockFormatter(name);
    return name;
  } catch {
    return USAGE_FALLBACK_TIME_ZONE;
  }
}

interface UsageRefusal {
  status: 401 | 403;
  error: string;
}

const APPROVE_AGAIN: UsageRefusal = {
  status: 401,
  error: "The signed moderator request is missing, expired or not valid for this page. Approve the request in your signer to read the totals.",
};

/**
 * Reads the signed request a moderator's read carries (NIP-98, kind `27235`). The library checks
 * the signature, the kind, that the event names exactly this address and a GET, and that it is
 * recent: the accepted age matches the time the dashboard reuses one signed request. On top of
 * that, an event dated further ahead of the server's clock than the clock tolerance is refused,
 * and the account must be one of the moderators.
 */
async function readUsageReader(request: Request, now: number): Promise<{ event: NostrEvent } | UsageRefusal> {
  let event: NostrEvent;
  try {
    event = await NIP98.verify(request, {
      maxAge: (USAGE_AUTH_MAX_AGE_SECONDS + USAGE_AUTH_MAX_AHEAD_SECONDS) * 1000,
      validatePayload: false,
      verifyEvent,
    });
  } catch {
    return APPROVE_AGAIN;
  }
  if (event.created_at > now + USAGE_AUTH_MAX_AHEAD_SECONDS) return APPROVE_AGAIN;
  if (!USAGE_MODERATOR_PUBKEYS.includes(event.pubkey)) return { status: 403, error: "This account cannot read usage totals." };
  return { event };
}

/**
 * Answers the three usage routes and returns undefined for any other path, so the Worker can pass
 * the request on. Check-ins come only from the app's own pages: a browser always names the origin
 * of a page that sends a POST, and anything else is refused. The totals carry no header that would
 * let another site's page read them.
 */
export async function handleUsageRequest(request: Request, url: URL, env: UsageEnv): Promise<Response | undefined> {
  if (url.pathname === USAGE_CHECKIN_PATH || url.pathname === USAGE_FORGET_PATH) {
    if (request.method !== "POST") return usageJson({ error: "Method not allowed" }, 405, { Allow: "POST" });
    if (!isAllowedDeviceSignalOrigin(request.headers.get("Origin"), url.origin)) {
      return usageJson({ error: "Origin is not allowed" }, 403);
    }
    if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
      return usageJson({ error: "Expected a JSON body" }, 415);
    }
    const text = await readSmallBody(request);
    let body: unknown;
    try {
      body = text === undefined ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (url.pathname === USAGE_CHECKIN_PATH) {
      const checkIn = parseUsageCheckIn(body);
      if (!checkIn) return usageJson({ error: "A valid check-in is required" }, 400);
      const db = env.USAGE_DB;
      if (!db) return usageJson({ error: "Usage counts are temporarily unavailable" }, 503);
      await recordCheckIn(db, checkIn, requestCountry(request), Math.floor(Date.now() / 1000));
      return usageJson({ ok: true }, 200);
    }

    const visitor = parseUsageForget(body);
    if (!visitor) return usageJson({ error: "A valid browser ID is required" }, 400);
    const db = env.USAGE_DB;
    if (!db) return usageJson({ error: "Usage counts are temporarily unavailable" }, 503);
    await forgetVisitor(db, visitor);
    return usageJson({ ok: true }, 200);
  }

  if (url.pathname === USAGE_SUMMARY_PATH) {
    if (request.method !== "GET") return usageJson({ error: "Method not allowed" }, 405, { Allow: "GET" });
    const now = Math.floor(Date.now() / 1000);
    const reader = await readUsageReader(request, now);
    if ("status" in reader) return usageJson({ error: reader.error }, reader.status, reader.status === 401 ? { "WWW-Authenticate": "Nostr" } : {});
    const db = env.USAGE_DB;
    if (!db) return usageJson({ error: "Usage counts are temporarily unavailable" }, 503);
    // The daily job deletes old rows. This covers a day on which it did not run.
    try {
      await runUsageRetention(env);
    } catch {
      // Reading the totals should not fail because a cleanup did.
    }
    return usageJson(await readUsageSummary(db, now, requestTimeZone(request)), 200);
  }

  return undefined;
}

let lastRetentionDay: string | undefined;

/**
 * Deletes rows older than the retention period. A Cron Trigger runs this once a day; a moderator's
 * read also runs it when this Worker instance has not done so today.
 */
export async function runUsageRetention(env: UsageEnv): Promise<void> {
  const db = env.USAGE_DB;
  if (!db) return;
  const today = usageDayOf(Math.floor(Date.now() / 1000));
  if (lastRetentionDay === today) return;
  await ensureSchema(db);
  // Rows that reached the tables of the first layout since they were emptied are moved first.
  await carryOverDateRows(db);
  // Ninety days including today are kept, so a day's rows are deleted once they are 90 days old.
  const oldestKeptHour = hourOf(Date.parse(`${usageDayOffset(today, 1 - USAGE_RETENTION_DAYS)}T00:00:00Z`) / SECOND_MS);
  await db.batch([
    db.prepare("DELETE FROM usage_hours WHERE hour < ?1").bind(oldestKeptHour),
    db.prepare("DELETE FROM usage_hour_facets WHERE hour < ?1").bind(oldestKeptHour),
  ]);
  lastRetentionDay = today;
}
