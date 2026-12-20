import { Activity, BookOpen, Library, Mic2, Music2, Radio, RotateCcw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useNetworkPulse } from "@/hooks/useNetworkPulse";
import type { LucideIcon } from "lucide-react";

function StatCard({ icon: Icon, label, value, detail }: { icon: LucideIcon; label: string; value: string | number; detail: string }) {
  return <article className="min-w-0 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground"><span>{label}</span><Icon className="size-4 shrink-0 text-primary" aria-hidden="true" /></div>
    <p className="mt-3 line-clamp-2 [overflow-wrap:anywhere] text-2xl font-bold tracking-tight">{value}</p>
    <p className="mt-1 [overflow-wrap:anywhere] text-xs text-muted-foreground">{detail}</p>
  </article>;
}

/** Relay query tool: a sampled snapshot of audio events on the enabled read relays. */
export function RelayQueryPanel() {
  const network = useNetworkPulse();
  return (
    <section aria-labelledby="network-analytics-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 id="network-analytics-heading" className="text-xl font-bold">Nostr network pulse</h2><p className="mt-1 text-sm text-muted-foreground">A sample of audio events discoverable on your enabled read relays. Counts are not global totals.</p></div><Button type="button" variant="outline" size="sm" onClick={() => void network.refetch()} disabled={network.isFetching}><RotateCcw className={`mr-2 size-4 ${network.isFetching ? "animate-spin" : ""}`} /> Refresh snapshot</Button></div>
      {network.isLoading && !network.data ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-28 rounded-xl" />)}</div> : network.isError ? <div className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground" role="status">Could not read the current relay snapshot.</div> : !network.data?.relays ? <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">Enable a read relay in Settings to see audio discovery stats.</div> : <>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard icon={Radio} label="Playable events found" value={network.data.tracks.toLocaleString()} detail="Recent sample · last 7 days" />
          <StatCard icon={Activity} label="Found in last 24h" value={network.data.lastDay.toLocaleString()} detail="In this relay query sample" />
          <StatCard icon={Users} label="Distinct publishers" value={network.data.creators.toLocaleString()} detail="Authors in sampled events" />
          <StatCard icon={Library} label="Read relays" value={network.data.relays} detail="Included in this snapshot" />
        </div>
        <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
          <article className="rounded-xl border border-border/60 bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3"><div><h3 className="font-semibold">Audio events over 7 days</h3><p className="text-xs text-muted-foreground">Playable events discovered per day</p></div><span className="text-sm font-semibold text-primary">{network.data.tracks.toLocaleString()} sampled</span></div>
            <div className="mt-5 grid h-36 grid-cols-7 items-end gap-2" role="img" aria-label={`Playable audio events by day over the last seven days: ${network.data.daily.map(day => `${day.label} ${day.total}`).join(", ")}`}>
              {network.data.daily.map(day => {
                const maxDay = Math.max(1, ...network.data.daily.map(item => item.total));
                return <div key={day.key} className="flex h-full flex-col items-center justify-end gap-2"><span className="text-[10px] tabular-nums text-muted-foreground">{day.total || ""}</span><div className="flex h-24 w-full items-end rounded-md bg-secondary/60"><div className="w-full rounded-md bg-gradient-to-t from-violet-700 to-fuchsia-400 transition-[height]" style={{ height: `${day.total ? Math.max(8, day.total / maxDay * 100) : 0}%` }} /></div><span className="text-[10px] text-muted-foreground">{day.label}</span></div>;
              })}
            </div>
          </article>
          <article className="rounded-xl border border-border/60 bg-card p-4 sm:p-5">
            <h3 className="font-semibold">Audio mix</h3><p className="text-xs text-muted-foreground">Formats in this relay sample</p>
            <div className="mt-5 space-y-4">{[
              { label: "Music", value: network.data.music, icon: Music2, color: "bg-violet-500" },
              { label: "Podcasts", value: network.data.podcasts, icon: Mic2, color: "bg-fuchsia-500" },
              { label: "Audiobooks", value: network.data.audiobooks, icon: BookOpen, color: "bg-rose-500" },
            ].map(item => <div key={item.label}><div className="mb-1.5 flex items-center justify-between text-sm"><span className="flex items-center gap-2"><item.icon className="size-4 text-muted-foreground" />{item.label}</span><span className="font-medium tabular-nums">{item.value.toLocaleString()} <span className="text-xs font-normal text-muted-foreground">{network.data.tracks ? `${Math.round(item.value / network.data.tracks * 100)}%` : "0%"}</span></span></div><div className="h-2 overflow-hidden rounded-full bg-secondary"><div className={`h-full rounded-full ${item.color}`} style={{ width: `${network.data.tracks ? item.value / network.data.tracks * 100 : 0}%` }} /></div></div>)}
            </div>
            <p className="mt-5 border-t border-border/60 pt-4 text-xs text-muted-foreground">{network.data.creators.toLocaleString()} unique publishers across {network.data.relays} enabled read {network.data.relays === 1 ? "relay" : "relays"}.</p>
          </article>
        </div>
        {network.data.tracks === 0 && <p className="text-sm text-muted-foreground">No playable audio surfaced in this sample. Results depend on relay coverage and event formats.</p>}
      </>}
    </section>
  );
}
