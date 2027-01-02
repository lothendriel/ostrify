import { useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useUsageSummary, usageSummaryErrorMessage } from "@/hooks/useUsageSummary";
import {
  USAGE_RANGE_DAYS,
  usageDeviceTimeZone,
  type UsageBreakdown,
  type UsageCounts,
  type UsageDayPoint,
  type UsagePeriodSummary,
  type UsagePlatform,
  type UsageRangeDays,
  type UsageSection,
} from "@/lib/usageProtocol";

/**
 * Anonymous usage totals for the moderator hub.
 *
 * Shows how many browsers used Ostrify, and when: online now, today, the last 7 and 30 days, a
 * chart by day, today by hour, and which app, area and country the use came from. Every figure is
 * a count of browsers over a period, so no row can be traced to a person. Dates and hours are
 * counted in the time zone of the moderator's device.
 */

const PLATFORM_LABELS: Record<UsagePlatform, string> = { web: "Web app", desktop: "Desktop app", android: "Android app" };

const SECTION_LABELS: Record<UsageSection, string> = {
  home: "Home",
  search: "Search",
  library: "Library",
  rooms: "Rooms",
  music: "Music",
  podcasts: "Podcasts",
  audiobooks: "Audiobooks",
  item: "Audio item",
  profiles: "Profiles and posts",
  settings: "Settings",
  other: "Other",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2027-01-01` as `1 Jan 2027`. */
function fullDate(day: string): string {
  const [year, month, date] = day.split("-");
  return `${Number(date)} ${MONTHS[Number(month) - 1]} ${year}`;
}

/** `2027-01-01` as `1 Jan`. */
function shortDate(day: string): string {
  const [, month, date] = day.split("-");
  return `${Number(date)} ${MONTHS[Number(month) - 1]}`;
}

/** A clock time from seconds, on this device's clock. */
function localClock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString(undefined, { hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** A zone's short name where it has a letters-only one, such as `EST` for `America/New_York`, beside its own name. */
function zoneName(zone: string): string {
  try {
    const short = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
      .formatToParts(new Date())
      .find((part) => part.type === "timeZoneName")?.value;
    // The world clock and zones named by their offset have no shorter name than their own.
    return short && /^[A-Z]{2,5}$/.test(short) && short.toUpperCase() !== zone.toUpperCase() ? `${short}, ${zone}` : zone;
  } catch {
    return zone;
  }
}

/** How one count compares with the count before it, as a short sentence. */
function comparison(current: number, previous: number, previousLabel: string): string {
  if (previous === 0) return current === 0 ? "None in either period." : `Up from none ${previousLabel}.`;
  const change = Math.round(((current - previous) / previous) * 100);
  if (change === 0) return `About the same as ${previousLabel} (${previous.toLocaleString()}).`;
  return change > 0
    ? `${change}% more than ${previousLabel} (${previous.toLocaleString()}).`
    : `${Math.abs(change)}% fewer than ${previousLabel} (${previous.toLocaleString()}).`;
}

/** How many of a period's browsers were seen for the first time and how many had been seen before. */
function firstSeenSentence(period: UsagePeriodSummary): string {
  const { visitors } = period.current;
  const seenBefore = Math.max(0, visitors - period.firstSeen);
  if (visitors === 0) return "No browsers in this period.";
  if (period.firstSeen === 0) return `All ${visitors.toLocaleString()} were seen before this period.`;
  if (seenBefore === 0) return `All ${visitors.toLocaleString()} were seen for the first time in this period.`;
  return `${period.firstSeen.toLocaleString()} seen for the first time in this period and ${seenBefore.toLocaleString()} seen before.`;
}

function share(value: number, total: number): number {
  return total > 0 ? Math.round((value / total) * 100) : 0;
}

/** Three figures side by side: browsers, of which signed in, of which playing. */
function CountRow({ counts, label = "" }: { counts: UsageCounts; label?: string }) {
  return (
    <div className="grid grid-cols-3 gap-3 text-center">
      {([
        ["Browsers", counts.visitors],
        ["Signed in", counts.signedIn],
        ["Playing", counts.playing],
      ] as const).map(([name, value]) => (
        <div key={name} className="rounded-lg border border-border/60 p-3">
          <p className="text-2xl font-semibold tabular-nums">{value.toLocaleString()}</p>
          <p className="mt-1 text-xs text-muted-foreground">{name}{label ? ` ${label}` : ""}</p>
        </div>
      ))}
    </div>
  );
}

/** A row of vertical bars, one per day or hour. The tallest bar fills the track. */
function BarChart({ label, bars }: { label: string; bars: { key: string; hint: string; value: number }[] }) {
  const total = bars.reduce((sum, bar) => sum + bar.value, 0);
  const busiest = bars.reduce((best, bar) => (bar.value > best.value ? bar : best), bars[0]);
  const max = Math.max(1, busiest.value);
  return (
    <div
      className="flex h-32 items-end gap-px"
      role="img"
      aria-label={`${label}. ${total.toLocaleString()} check-ins in all. The busiest is ${busiest.hint}.`}
    >
      {bars.map((bar) => (
        <div key={bar.key} title={bar.hint} className="flex h-full min-w-0 flex-1 items-end">
          <div
            className={`w-full rounded-sm ${bar.value > 0 ? "bg-primary/70 hover:bg-primary" : "bg-border"} motion-safe:transition-colors`}
            style={{ height: bar.value > 0 ? `${Math.max(4, (bar.value / max) * 100)}%` : "2%" }}
          />
        </div>
      ))}
    </div>
  );
}

/** One group beside another, as labelled bars. A browser counts in every group it was seen in. */
function Breakdown({ title, total, rows }: { title: string; total: number; rows: UsageBreakdown[] }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">Nothing to show for this range yet.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {rows.map((row) => (
            <li key={row.value}>
              <div className="mb-1 flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">{row.value}</span>
                <span className="shrink-0 font-medium tabular-nums">
                  {row.visitors.toLocaleString()}
                  <span className="ml-1 text-xs font-normal text-muted-foreground">{share(row.visitors, total)}%</span>
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-secondary">
                <div className="h-full rounded-full bg-primary/70" style={{ width: `${share(row.visitors, total)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>;
}

export function UsageDashboardPanel() {
  const [range, setRange] = useState<UsageRangeDays>(30);
  const summary = useUsageSummary();
  const data = summary.data;

  if (!data) {
    if (summary.isError) {
      return (
        <div className="space-y-3" role="alert">
          <p className="text-sm text-muted-foreground">{usageSummaryErrorMessage(summary.error)}</p>
          <Button variant="outline" className="gap-2" onClick={() => void summary.refetch()}>
            <RefreshCw className="size-4" aria-hidden="true" /> Try again
          </Button>
        </div>
      );
    }
    return (
      <div className="space-y-4" role="status" aria-label="Loading usage totals">
        <div className="grid grid-cols-3 gap-3">
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-16 rounded-lg" />
        </div>
        <Skeleton className="h-32 w-full" />
        <div className="grid gap-6 sm:grid-cols-3">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      </div>
    );
  }

  const rangeSummary = data.ranges[range];
  const chartDays = data.days.slice(-range);
  const hours = data.hoursToday;
  const currentHour = data.currentHour;
  // The Worker says which zone it counted in. It is usually this device's own, and the world
  // clock when this device named none that the Worker could use. The hour chart is labelled
  // accordingly.
  const deviceZone = usageDeviceTimeZone();
  const countedInDeviceZone = deviceZone !== undefined && data.timeZone === deviceZone;
  const hourClockLabel = countedInDeviceZone ? "your time" : "world clock time, UTC";
  const hourHintClock = countedInDeviceZone ? "" : " UTC";
  const nextDayBegins = new Date(data.nextDayStartsAt * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sections = rangeSummary.sections.map((row) => ({ ...row, value: SECTION_LABELS[row.value as UsageSection] ?? row.value }));
  const platforms = rangeSummary.platforms.map((row) => ({ ...row, value: PLATFORM_LABELS[row.value as UsagePlatform] ?? row.value }));
  const countries = rangeSummary.countries;
  const daysOf = (points: UsageDayPoint[]) => points.map((point) => ({
    key: point.day,
    value: point.visitors,
    hint: `${shortDate(point.day)}: ${point.visitors.toLocaleString()} browsers${point.signedIn ? `, ${point.signedIn.toLocaleString()} signed in` : ""}${point.playing ? `, ${point.playing.toLocaleString()} playing` : ""}`,
  }));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Updated {localClock(data.generatedAt)} your time. Refreshes every minute while this page is open.
        </p>
        <Button variant="outline" size="sm" className="gap-2" disabled={summary.isFetching} onClick={() => void summary.refetch()}>
          <RefreshCw className="size-4" aria-hidden="true" /> {summary.isFetching ? "Updating…" : "Refresh"}
        </Button>
      </div>
      {summary.isError && (
        <p className="text-sm text-muted-foreground" role="status">The latest refresh failed, so these figures may be a few minutes old.</p>
      )}

      <section className="space-y-3" aria-label="Online now">
        <h3 className="text-sm font-semibold">Online now</h3>
        <CountRow counts={data.online} label={`in the last ${data.onlineWindowSeconds / 60} minutes`} />
      </section>

      <section className="space-y-4" aria-label="Totals by period">
        {([
          ["Today so far", data.today, "yesterday as a whole day"],
          ["Last 7 days", data.week, "the 7 days before"],
          ["Last 30 days", data.month, "the 30 days before"],
        ] as const).map(([title, period, previousLabel]) => (
          <div key={title} className="space-y-2">
            <h3 className="text-sm font-semibold">{title}</h3>
            <CountRow counts={period.current} />
            <Note>
              {firstSeenSentence(period)} {comparison(period.current.visitors, period.previous.visitors, previousLabel)}
            </Note>
          </div>
        ))}
      </section>

      <section className="space-y-3" aria-label="Browsers by day">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">Browsers by day</h3>
          <div className="flex items-center gap-2" role="group" aria-label="Chart range">
            {USAGE_RANGE_DAYS.map((days) => (
              <Button key={days} size="sm" variant={range === days ? "default" : "outline"} aria-pressed={range === days} onClick={() => setRange(days)}>
                {days} days
              </Button>
            ))}
          </div>
        </div>
        <BarChart label={`Browsers per day, ${fullDate(chartDays[0].day)} to ${fullDate(chartDays[chartDays.length - 1].day)}`} bars={daysOf(chartDays)} />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>{fullDate(chartDays[0].day)}</span>
          <span>{fullDate(chartDays[chartDays.length - 1].day)}</span>
        </div>
      </section>

      <section className="space-y-3" aria-label="Today by hour">
        <h3 className="text-sm font-semibold">Today by hour ({hourClockLabel})</h3>
        <BarChart
          label="Browsers per hour today so far"
          bars={hours.map((value, hour) => ({ key: String(hour), value, hint: `${String(hour).padStart(2, "0")}:00${hourHintClock}${hour === currentHour ? " so far" : ""}: ${value.toLocaleString()} browsers` }))}
        />
        <div className="flex justify-between text-xs text-muted-foreground">
          {[0, 6, 12, 18, 23].map((hour) => <span key={hour}>{String(hour).padStart(2, "0")}:00</span>)}
        </div>
      </section>

      <section className="grid gap-6 sm:grid-cols-3" aria-label={`Where the use came from in the last ${range} days`}>
        <Breakdown title="By app" total={rangeSummary.total.visitors} rows={platforms} />
        <Breakdown title="By area of the app" total={rangeSummary.total.visitors} rows={sections} />
        <Breakdown title="By country" total={rangeSummary.total.visitors} rows={countries} />
        <p className="text-xs text-muted-foreground sm:col-span-3">
          Groups cover the last {range} days, in which {rangeSummary.total.visitors.toLocaleString()} browsers used Ostrify. A browser that used several apps, areas or countries counts in each, so a column does not add up to the total. Countries are the fifteen with the most browsers, as the network reported them for each connection.
        </p>
      </section>

      <section className="space-y-2 rounded-lg border border-border/60 p-4" aria-label="How these counts are made">
        <h3 className="text-sm font-semibold">How these counts are made</h3>
        <Note>Each open app reports every few minutes that it is active, with a random ID made up by that browser. A browser counts once per period however often it reports, so these are counts of browsers, not people: one person using a phone and a computer counts as two.</Note>
        <Note>“First seen” means the browser has no earlier day in the kept records, which reach back at most 90 days. Everything else in that period was seen before.</Note>
        <Note>For today, the last 7 days and the last 30 days, “Signed in” and “Playing” are browsers that said so at any point in that period. For online now, they said so in their latest report. Nothing names an account, a track or a page, and only totals are stored and shown.</Note>
        <Note>
          {countedInDeviceZone
            ? <>Days and hours follow the time zone of this device ({zoneName(data.timeZone)}), so a new day begins at {nextDayBegins} your time.</>
            : deviceZone
              ? <>Days and hours follow the world clock (UTC), because the server could not use the time zone of this device ({deviceZone}). For you, a new day begins at {nextDayBegins}.</>
              : <>Days and hours follow the world clock (UTC), because this device did not name a time zone. For you, a new day begins at {nextDayBegins}.</>}
        </Note>
        <Note>Records are kept for {data.retentionDays} days, and counting began when this feature reached the live site, so earlier days show none.</Note>
      </section>
    </div>
  );
}
