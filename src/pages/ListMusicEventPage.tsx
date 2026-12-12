import { useReturnPath } from "@/lib/returnPath";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { useQueryClient } from "@tanstack/react-query";
import { useSeoMeta } from "@unhead/react";
import { Temporal } from "@js-temporal/polyfill";
import { nip19 } from "nostr-tools";
import { ArrowLeft, CalendarDays, CheckCircle2 } from "lucide-react";
import { LoginArea } from "@/components/auth/LoginArea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { useUploadFile } from "@/hooks/useUploadFile";
import { normalizeRelayAddress } from "@/lib/appRelays";
import { sanitizeUrl } from "@/lib/sanitize";

const DEFAULT_TAGS = ["music", "musicevent", "livemusic", "concert", "gig", "musicfestival"];
const inputStyle = "bg-background/70";

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function validUrl(value: string, label: string): string | undefined {
  if (!value) return undefined;
  const url = sanitizeUrl(value);
  if (!url) throw new Error(`${label} must be a valid HTTPS URL without credentials.`);
  return url;
}

function timestamp(value: string, zone: string): number {
  try {
    return Math.floor(Temporal.PlainDateTime.from(value).toZonedDateTime(zone, { disambiguation: "reject" }).epochMilliseconds / 1000);
  } catch {
    throw new Error("Check the date, time and time zone. Times skipped or repeated during daylight saving changes cannot be used.");
  }
}

function participants(value: string): string[][] {
  return value.split(/[\s,]+/).filter(Boolean).map((key) => {
    let pubkey = key;
    if (pubkey.startsWith("nostr:")) pubkey = pubkey.slice(6);
    if (pubkey.startsWith("npub1") || pubkey.startsWith("nprofile1")) {
      try {
        const decoded = nip19.decode(pubkey);
        if (decoded.type === "npub") pubkey = decoded.data;
        else if (decoded.type === "nprofile") pubkey = decoded.data.pubkey;
        else throw new Error();
      } catch { throw new Error("Check participant keys: use an npub, nprofile, or 64-character public key."); }
    }
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error("Check participant keys: use an npub, nprofile, or 64-character public key.");
    return ["p", pubkey.toLowerCase()];
  });
}

type Pending = { event: NostrEvent; relays: string[] };
type Result = { event: NostrEvent; accepted: string[]; total: number };

export default function ListMusicEventPage() {
  const returnPath = useReturnPath("/music-news#music-events");
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const upload = useUploadFile();
  const [allDay, setAllDay] = useState(false);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending>();
  const [result, setResult] = useState<Result>();
  const [zone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const timeZones = Array.from(new Set([zone, "UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])])).sort();

  useSeoMeta({ title: "List a music event — Ostrify", description: "Share a public music event on Nostr." });

  async function deliver(item: Pending) {
    const outcomes = await Promise.allSettled(item.relays.map(relay => nostr.relay(relay).event(item.event, { signal: AbortSignal.timeout(8000) })));
    const accepted = item.relays.filter((_, index) => outcomes[index].status === "fulfilled");
    if (!accepted.length) throw new Error("No write relay confirmed the event. A relay may still have received it; retry sends the same signed event, not a new listing.");
    setResult({ event: item.event, accepted, total: item.relays.length });
    setPending(undefined);
    void queryClient.invalidateQueries({ queryKey: ["nostr", "music-calendar-relay"] });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || busy || pending || result) return;
    const data = new FormData(event.currentTarget);
    setError("");
    setBusy(true);
    try {
      const excluded = new Set(config.excludedUserRelays.write.map(normalizeRelayAddress));
      const relays = [...new Set(config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url))];
      if (!relays.length) throw new Error("Enable a write relay in Settings before publishing.");
      const title = text(data, "title");
      const startValue = text(data, "start");
      const endValue = text(data, "end");
      const timeZone = text(data, "timezone");
      if (!title || !startValue) throw new Error("Enter an event title and start date.");
      const tags: string[][] = [["d", crypto.randomUUID()], ["title", title]];
      if (allDay) {
        const start = Temporal.PlainDate.from(startValue);
        const end = endValue ? Temporal.PlainDate.from(endValue) : undefined;
        if (end && Temporal.PlainDate.compare(end, start) < 0) throw new Error("The last day cannot be before the start date.");
        tags.push(["start", start.toString()]);
        // The form asks for the inclusive last day; NIP-52 uses an exclusive end.
        if (end) tags.push(["end", end.add({ days: 1 }).toString()]);
      } else {
        const start = timestamp(startValue, timeZone);
        const end = endValue ? timestamp(endValue, timeZone) : undefined;
        if (end !== undefined && end <= start) throw new Error("The end time must be after the start time.");
        if (end !== undefined && end - start > 366 * 86400) throw new Error("Timed events cannot span more than 366 days.");
        tags.push(["start", String(start)], ["start_tzid", timeZone]);
        if (end !== undefined) tags.push(["end", String(end)]);
        const firstDay = Math.floor(start / 86400);
        const lastDay = Math.floor(((end ?? start + 1) - 1) / 86400);
        for (let day = firstDay; day <= lastDay; day++) tags.push(["D", String(day)]);
      }
      const imageUrl = validUrl(text(data, "image"), "Image URL");
      const link = validUrl(text(data, "link"), "Event or ticket link");
      const participantTags = participants(text(data, "participants"));
      const hashtags = text(data, "hashtags").split(/[\s,]+/).filter(Boolean).map(tag => tag.replace(/^#+/, "").toLowerCase());
      if (hashtags.some(tag => !/^[\p{L}\p{N}_-]+$/u.test(tag))) throw new Error("Hashtags may contain letters, numbers, underscores and hyphens. Separate them with spaces or commas.");
      const description = text(data, "description");
      const artists = text(data, "artists");
      const content = [description, artists ? `Artists and organizers: ${artists}` : ""].filter(Boolean).join("\n\n");
      const summary = text(data, "summary");
      const location = text(data, "location");
      if (summary) tags.push(["summary", summary]);
      if (location) tags.push(["location", location]);
      if (link) tags.push(["r", link]);
      tags.push(...participantTags, ...[...new Set([...DEFAULT_TAGS, ...hashtags.filter(Boolean)])].map(tag => ["t", tag]));
      if (file && imageUrl) throw new Error("Choose either an image upload or an image URL, not both.");
      if (window.location.protocol === "https:" && window.location.hostname !== "localhost" && !window.location.hostname.endsWith(".localhost")) tags.push(["client", window.location.hostname]);
      let image = imageUrl;
      if (file) {
        if (!file.type.startsWith("image/")) throw new Error("Choose an image file for the event flyer.");
        const uploaded = await upload.mutateAsync(file);
        image = validUrl(uploaded.find(([name]) => name === "url")?.[1] ?? "", "Uploaded image URL");
        if (!image) throw new Error("The upload did not return an image URL.");
      }
      if (image) tags.push(["image", image]);
      const signed = await user.signer.signEvent({ kind: allDay ? 31922 : 31923, content, tags, created_at: Math.floor(Date.now() / 1000) });
      if (signed.pubkey !== user.pubkey) throw new Error("The signer returned a different account. The event was not published.");
      const item = { event: signed, relays };
      setPending(item);
      await deliver(item);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not publish the event. Please try again.");
    } finally { setBusy(false); }
  }

  async function retry() {
    if (!pending || busy || user?.pubkey !== pending.event.pubkey) return;
    setBusy(true); setError("");
    try { await deliver(pending); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not confirm delivery."); } finally { setBusy(false); }
  }

  const identifier = result?.event.tags.find(([name]) => name === "d")?.[1];
  const address = result && identifier ? nip19.naddrEncode({ kind: result.event.kind, pubkey: result.event.pubkey, identifier, relays: result.accepted }) : undefined;

  return <main className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
    <Link to={returnPath} className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"><ArrowLeft className="size-4" aria-hidden="true" />Back to music events</Link>
    <header className="space-y-2"><p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-primary"><CalendarDays className="size-4" aria-hidden="true" />Share on Nostr</p><h1 className="text-3xl font-bold tracking-tight sm:text-4xl">List a music event</h1><p className="max-w-2xl text-muted-foreground">Bring people together around live music. Your event will be signed by your Nostr account and published publicly to your write relays.</p></header>
    {result ? <div role="status" className="space-y-4 rounded-xl border bg-card p-6"><div className="flex items-center gap-2 font-semibold"><CheckCircle2 className="size-5 text-primary" />Your event was published</div><p className="text-sm text-muted-foreground">{result.accepted.length} of {result.total} write relays confirmed the event. Other relays may not have received it, and acceptance does not guarantee retention. Discovery depends on your read relays.</p><div className="flex flex-wrap gap-3">{address && <Button asChild><Link to={`/${address}`} state={{ calendarEvent: result.event }}>View event details</Link></Button>}<Button variant="outline" asChild><Link to="/music-news">Back to music news</Link></Button></div></div> : <>
      {!user && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4"><p className="text-sm text-muted-foreground">Sign in with Nostr to publish your event.</p><LoginArea /></div>}
      {pending && <div role="alert" className="space-y-3 rounded-xl border border-amber-500/50 bg-card p-4"><p className="font-semibold">Delivery not confirmed</p><p className="text-sm text-muted-foreground">The event may already be on a relay. Retry sends the same signed event. Leaving this page loses the safe retry; check your relays before creating another listing.</p><Button type="button" onClick={() => void retry()} disabled={busy || user?.pubkey !== pending.event.pubkey}>{busy ? "Retrying…" : "Retry delivery"}</Button>{user?.pubkey !== pending.event.pubkey && <p className="text-sm">Switch back to the account that signed this event to retry.</p>}</div>}
      {error && <p role="alert" className="rounded-lg border border-destructive/50 bg-card p-4 text-sm text-destructive">{error}</p>}
      <form onSubmit={submit} className="space-y-6">
        <fieldset disabled={busy || !!pending} className="space-y-6 disabled:opacity-60">
          <section className="space-y-4 rounded-xl border bg-card p-5 sm:p-6"><div><h2 className="text-xl font-semibold">The essentials</h2><p className="mt-1 text-sm text-muted-foreground">Give your event a name and let people know when it starts.</p></div>
            <div className="space-y-2"><Label htmlFor="title">Event title <span aria-hidden="true">*</span></Label><Input className={inputStyle} id="title" name="title" required maxLength={200} placeholder="e.g. Live at the Bluebird" /></div>
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={allDay} onChange={e => setAllDay(e.target.checked)} className="size-4 accent-primary" />All-day event</label>
            <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="start">{allDay ? "Start date" : "Start date and time"} *</Label><Input className={inputStyle} id="start" name="start" type={allDay ? "date" : "datetime-local"} required /></div><div className="space-y-2"><Label htmlFor="end">{allDay ? "Last day (optional)" : "End date and time (optional)"}</Label><Input className={inputStyle} id="end" name="end" type={allDay ? "date" : "datetime-local"} /></div></div>
            {!allDay && <div className="space-y-2"><Label htmlFor="timezone">Event time zone *</Label><select id="timezone" name="timezone" defaultValue={zone} className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary">{timeZones.map(tz => <option key={tz} value={tz}>{tz}</option>)}</select><p className="text-xs text-muted-foreground">Choose the time zone where the event takes place. Attendees see times in their local zone.</p></div>}
          </section>
          <section className="space-y-4 rounded-xl border bg-card p-5 sm:p-6"><div><h2 className="text-xl font-semibold">Event details</h2><p className="mt-1 text-sm text-muted-foreground">All fields below are optional, but help people discover your event.</p></div>
            <div className="space-y-2"><Label htmlFor="summary">Short summary</Label><Input className={inputStyle} id="summary" name="summary" maxLength={300} placeholder="A few words about the event" /></div>
            <div className="space-y-2"><Label htmlFor="description">Description</Label><Textarea className={inputStyle} id="description" name="description" rows={5} placeholder="Share the lineup, schedule, accessibility information, and anything else people should know." /></div>
            <div className="space-y-2"><Label htmlFor="location">Location or online event link</Label><Input className={inputStyle} id="location" name="location" placeholder="Venue, address, or online meeting link" /></div>
            <div className="space-y-2"><Label htmlFor="link">Ticket or event website URL</Label><Input className={inputStyle} id="link" name="link" type="url" placeholder="https://…" /><p className="text-xs text-muted-foreground">HTTPS links only.</p></div>
            <div className="space-y-2"><Label htmlFor="artists">Artists and organizers</Label><Input className={inputStyle} id="artists" name="artists" placeholder="Names of the performers or organizers" /><p className="text-xs text-muted-foreground">Names are included in the event description.</p></div>
            <div className="space-y-2"><Label htmlFor="participants">Tag participants by Nostr public key</Label><Textarea className={inputStyle} id="participants" name="participants" rows={2} placeholder="npub1…" /><p className="text-xs text-muted-foreground">Optional npub, nprofile, or hex public keys, separated by spaces or commas. Never enter a private key.</p></div>
          </section>
          <section className="space-y-4 rounded-xl border bg-card p-5 sm:p-6"><div><h2 className="text-xl font-semibold">Artwork & discovery</h2><p className="mt-1 text-sm text-muted-foreground">Add a flyer and help listeners find your event.</p></div>
            <div className="space-y-2"><Label htmlFor="file">Upload event image or flyer</Label><Input className={inputStyle} id="file" type="file" accept="image/*" onChange={e => setFile(e.target.files?.[0])} /><p className="text-xs text-muted-foreground">Uploaded publicly to your configured Blossom server when you publish.</p></div>
            <div className="space-y-2"><Label htmlFor="image">Or use an HTTPS image URL</Label><Input className={inputStyle} id="image" name="image" type="url" placeholder="https://…" /></div>
            <div className="space-y-2"><Label htmlFor="hashtags">Genre and location hashtags</Label><Input className={inputStyle} id="hashtags" name="hashtags" placeholder="#jazz #austinmusic" /><p className="text-xs text-muted-foreground">Separate tags with spaces or commas. Added automatically: {DEFAULT_TAGS.map(tag => `#${tag}`).join(" ")}.</p></div>
          </section>
          <div className="space-y-3"><p className="text-sm text-muted-foreground">This listing is public. Relays and other clients may keep copies even if it is later changed or deleted.</p><Button type="submit" disabled={!user || busy}>{busy ? (upload.isPending ? "Uploading image…" : "Publishing event…") : "Publish event"}</Button></div>
        </fieldset>
      </form>
    </>}
  </main>;
}
