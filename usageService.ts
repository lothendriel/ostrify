import { NIP98, type NostrEvent } from "@nostrify/nostrify";
import { verifyEvent } from "nostr-tools/pure";
import { isAllowedDeviceSignalOrigin } from "./src/lib/deviceSignalProtocol";
import {
  USAGE_AUTH_MAX_AGE_SECONDS,
  USAGE_AUTH_MAX_AHEAD_SECONDS,
  USAGE_CHECKIN_PATH,
  USAGE_FORGET_PATH,
  USAGE_MAX_BODY_BYTES,
  USAGE_MODERATOR_PUBKEYS,
  USAGE_ONLINE_WINDOW_SECONDS,
  USAGE_RETENTION_DAYS,
  USAGE_SUMMARY_PATH,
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
 * connection, which is the only thing it reads from Cloudflare's request data, and keeps counts
 * by day and hour. Rows are deleted after 90 days. Only a moderator can read the totals, and that
 * request carries a NIP-98 event signed by one of the moderator accounts.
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

/*
 * `day` comes first in every primary key, because nearly every read is a range of days. The
 * indexes that start with `visitor` serve the two lookups by browser: "seen before this day" and
 * forgetting a browser that turned reporting off.
 */
const SCHEMA: readonly string[] = [
  // `signed_in` and `playing` stay set once a browser said so that day. `last_signed_in` and
  // `last_playing` hold what its latest check-in said, for the "online now" figure.
  `CREATE TABLE IF NOT EXISTS usage_daily (
    day TEXT NOT NULL,
    visitor TEXT NOT NULL,
    last_seen_at INTEGER NOT NULL,
    signed_in INTEGER NOT NULL DEFAULT 0,
    playing INTEGER NOT NULL DEFAULT 0,
    last_signed_in INTEGER NOT NULL DEFAULT 0,
    last_playing INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, visitor)
  )`,
  `CREATE TABLE IF NOT EXISTS usage_hourly (
    day TEXT NOT NULL,
    hour INTEGER NOT NULL,
    visitor TEXT NOT NULL,
    PRIMARY KEY (day, hour, visitor)
  )`,
  `CREATE TABLE IF NOT EXISTS usage_facets (
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    visitor TEXT NOT NULL,
    PRIMARY KEY (day, kind, value, visitor)
  )`,
  "CREATE INDEX IF NOT EXISTS usage_daily_by_visitor ON usage_daily (visitor, day)",
  "CREATE INDEX IF NOT EXISTS usage_hourly_by_visitor ON usage_hourly (visitor, day)",
  "CREATE INDEX IF NOT EXISTS usage_facets_by_visitor ON usage_facets (visitor, day)",
];

/** The tables are created by the Worker on first use, so no migration step is needed. */
const schemaReady = new WeakMap<UsageDatabase, Promise<void>>();

function ensureSchema(db: UsageDatabase): Promise<void> {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = (async () => {
      for (const statement of SCHEMA) await db.prepare(statement).run();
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
  const day = usageDayOf(now);
  const hour = new Date(now * 1000).getUTCHours();
  const visitor = usageVisitorHash(checkIn.visitor);
  const statements: UsageStatement[] = [
    // One row per browser and day. Later check-ins move the "last seen" time forward and replace
    // the latest check-in's answers, while a fact that was true at any check-in of the day stays
    // true for the day.
    db.prepare(`INSERT INTO usage_daily (day, visitor, last_seen_at, signed_in, playing, last_signed_in, last_playing)
      VALUES (?1, ?2, ?3, ?4, ?5, ?4, ?5)
      ON CONFLICT (day, visitor) DO UPDATE SET last_seen_at = excluded.last_seen_at,
        last_signed_in = excluded.last_signed_in, last_playing = excluded.last_playing,
        signed_in = MAX(signed_in, excluded.signed_in), playing = MAX(playing, excluded.playing)`)
      .bind(day, visitor, now, checkIn.signedIn ? 1 : 0, checkIn.playing ? 1 : 0),
    // One row per browser and hour, for the hourly picture of today.
    db.prepare("INSERT OR IGNORE INTO usage_hourly (day, hour, visitor) VALUES (?1, ?2, ?3)").bind(day, hour, visitor),
    // One row per browser, day and value, for the breakdowns. A browser that moves between areas
    // during the day gets a row for each.
    db.prepare("INSERT OR IGNORE INTO usage_facets (day, kind, value, visitor) VALUES (?1, 'platform', ?2, ?3)")
      .bind(day, checkIn.platform, visitor),
    db.prepare("INSERT OR IGNORE INTO usage_facets (day, kind, value, visitor) VALUES (?1, 'section', ?2, ?3)")
      .bind(day, checkIn.section, visitor),
  ];
  if (country) {
    statements.push(db.prepare("INSERT OR IGNORE INTO usage_facets (day, kind, value, visitor) VALUES (?1, 'country', ?2, ?3)")
      .bind(day, country, visitor));
  }
  await db.batch(statements);
}

/** Removes every row of one browser, when it turns reporting off. */
async function forgetVisitor(db: UsageDatabase, visitorId: string): Promise<void> {
  await ensureSchema(db);
  const visitor = usageVisitorHash(visitorId);
  await db.batch([
    db.prepare("DELETE FROM usage_daily WHERE visitor = ?1").bind(visitor),
    db.prepare("DELETE FROM usage_hourly WHERE visitor = ?1").bind(visitor),
    db.prepare("DELETE FROM usage_facets WHERE visitor = ?1").bind(visitor),
  ]);
}

const PERIOD_SQL = `SELECT
  COUNT(DISTINCT visitor) AS visitors,
  COUNT(DISTINCT CASE WHEN signed_in = 1 THEN visitor END) AS signedIn,
  COUNT(DISTINCT CASE WHEN playing = 1 THEN visitor END) AS playing
  FROM usage_daily WHERE day BETWEEN ?1 AND ?2`;

const FIRST_SEEN_SQL = `SELECT COUNT(DISTINCT d.visitor) AS visitors
  FROM usage_daily d
  WHERE d.day BETWEEN ?1 AND ?2
    AND NOT EXISTS (SELECT 1 FROM usage_daily e WHERE e.visitor = d.visitor AND e.day < ?1)`;

const FACETS_SQL = `SELECT value, COUNT(DISTINCT visitor) AS visitors FROM usage_facets
  WHERE day >= ?1 AND kind = ?2 AND value <> '' GROUP BY value ORDER BY visitors DESC, value`;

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

/** Builds the totals a moderator sees, for both day ranges at once. `now` is the Worker's clock, in seconds. */
export async function readUsageSummary(db: UsageDatabase, now: number): Promise<UsageSummary> {
  await ensureSchema(db);
  const today = usageDayOf(now);
  const yesterday = usageDayOffset(today, -1);
  const weekStart = usageDayOffset(today, -6);
  const monthStart = usageDayOffset(today, -29);
  const quarterStart = usageDayOffset(today, -89);
  const [
    online, todayPeriod, yesterdayPeriod, todayFirstSeen,
    weekPeriod, weekFirstSeen, previousWeek,
    monthPeriod, monthFirstSeen, previousMonth,
    quarterPeriod, daysWithRows, hoursWithRows,
    platforms30, sections30, countries30, platforms90, sections90, countries90,
  ] = (await db.batch([
    // Active in the last ten minutes, as their latest check-in described them. The window can
    // reach back over midnight, so yesterday is included.
    db.prepare(`SELECT
      COUNT(DISTINCT visitor) AS visitors,
      COUNT(DISTINCT CASE WHEN last_signed_in = 1 THEN visitor END) AS signedIn,
      COUNT(DISTINCT CASE WHEN last_playing = 1 THEN visitor END) AS playing
      FROM usage_daily WHERE day >= ?1 AND last_seen_at >= ?2`).bind(yesterday, now - USAGE_ONLINE_WINDOW_SECONDS),
    // Today so far, beside yesterday as a whole day, and the browsers seen for the first time today.
    db.prepare(PERIOD_SQL).bind(today, today),
    db.prepare(PERIOD_SQL).bind(yesterday, yesterday),
    db.prepare(FIRST_SEEN_SQL).bind(today, today),
    // The last 7 days including today, beside the 7 days before them.
    db.prepare(PERIOD_SQL).bind(weekStart, today),
    db.prepare(FIRST_SEEN_SQL).bind(weekStart, today),
    db.prepare(PERIOD_SQL).bind(usageDayOffset(today, -13), usageDayOffset(today, -7)),
    // The last 30 days including today, beside the 30 days before them.
    db.prepare(PERIOD_SQL).bind(monthStart, today),
    db.prepare(FIRST_SEEN_SQL).bind(monthStart, today),
    db.prepare(PERIOD_SQL).bind(usageDayOffset(today, -59), usageDayOffset(today, -30)),
    // The last 90 days including today, for the longer chart and its groups.
    db.prepare(PERIOD_SQL).bind(quarterStart, today),
    db.prepare(`SELECT day,
      COUNT(DISTINCT visitor) AS visitors,
      COUNT(DISTINCT CASE WHEN signed_in = 1 THEN visitor END) AS signedIn,
      COUNT(DISTINCT CASE WHEN playing = 1 THEN visitor END) AS playing
      FROM usage_daily WHERE day >= ?1 GROUP BY day ORDER BY day`).bind(quarterStart),
    db.prepare("SELECT hour, COUNT(DISTINCT visitor) AS visitors FROM usage_hourly WHERE day = ?1 GROUP BY hour ORDER BY hour")
      .bind(today),
    db.prepare(FACETS_SQL).bind(monthStart, "platform"),
    db.prepare(FACETS_SQL).bind(monthStart, "section"),
    db.prepare(`${FACETS_SQL} LIMIT 15`).bind(monthStart, "country"),
    db.prepare(FACETS_SQL).bind(quarterStart, "platform"),
    db.prepare(FACETS_SQL).bind(quarterStart, "section"),
    db.prepare(`${FACETS_SQL} LIMIT 15`).bind(quarterStart, "country"),
  ])).map((result) => result.results);
  const first = (rows: UsageRow[] | undefined): UsageRow | undefined => rows?.[0];

  const days: UsageDayPoint[] = [];
  const byDay = new Map(daysWithRows.map((row) => [String(row.day), row]));
  for (let offset = 0; offset < 90; offset++) {
    const day = usageDayOffset(quarterStart, offset);
    days.push({ day, ...readCounts(byDay.get(day)) });
  }

  const hoursToday: number[] = new Array<number>(24).fill(0);
  for (const row of hoursWithRows) {
    const hour = numberOf(row, "hour");
    if (hour < 24) hoursToday[hour] = numberOf(row, "visitors");
  }

  const ranges: Record<UsageRangeDays, UsageRangeSummary> = {
    30: readRange(first(monthPeriod), platforms30, sections30, countries30),
    90: readRange(first(quarterPeriod), platforms90, sections90, countries90),
  };

  return {
    v: 1,
    generatedAt: now,
    onlineWindowSeconds: USAGE_ONLINE_WINDOW_SECONDS,
    retentionDays: USAGE_RETENTION_DAYS,
    online: readCounts(first(online)),
    today: readPeriod(first(todayPeriod), first(yesterdayPeriod), first(todayFirstSeen)),
    week: readPeriod(first(weekPeriod), first(previousWeek), first(weekFirstSeen)),
    month: readPeriod(first(monthPeriod), first(previousMonth), first(monthFirstSeen)),
    days,
    hoursToday,
    ranges,
  };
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
    return usageJson(await readUsageSummary(db, now), 200);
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
  // Ninety days including today are kept, so a day's rows are deleted once they are 90 days old.
  const oldestKeptDay = usageDayOffset(today, 1 - USAGE_RETENTION_DAYS);
  await db.batch([
    db.prepare("DELETE FROM usage_daily WHERE day < ?1").bind(oldestKeptDay),
    db.prepare("DELETE FROM usage_hourly WHERE day < ?1").bind(oldestKeptDay),
    db.prepare("DELETE FROM usage_facets WHERE day < ?1").bind(oldestKeptDay),
  ]);
  lastRetentionDay = today;
}
