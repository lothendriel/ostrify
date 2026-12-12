import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { Activity, CheckCircle2, Database, HardDrive, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLibraryPublish } from '@/hooks/useNostrPublish';
import {
  CAPTURE_LIMIT_KIND,
  fetchSharedCaptureLimit,
  readCachedSharedLimit,
  sharedLimitTemplate,
  writeCachedSharedLimit,
} from '@/lib/captureLimitSettings';
import {
  countAudioCatalogEvents,
  readLastCompleteAudioCatalogCount,
  writeLastCompleteAudioCatalogCount,
  type AudioCatalogProgress,
  type SavedAudioCatalogCount,
} from '@/lib/audioCatalogStats';
import { OSTRIFY_RELAY_URL } from '@/lib/appRelays';
import {
  AUDIO_CATALOG_CAPTURE_ENABLED_EVENT,
  AUDIO_CATALOG_CAPTURE_LIMIT_EVENT,
  AUDIO_CATALOG_CAPTURE_STATUS_EVENT,
  isAllowedAudioCatalogCaptureUser,
  EMPTY_AUDIO_CATALOG_CAPTURE_STATUS,
  audioCatalogCaptureEnabledKey,
  DEFAULT_AUDIO_CATALOG_CAPTURE_LIMIT,
  isAudioCatalogCaptureEnabled,
  readAudioCatalogCaptureStatus,
  readAudioCatalogCaptureLimit,
  loadCachedSharedCaptureLimit,
  setSharedCaptureLimit,
  type AudioCatalogCaptureStatus,
  type AudioCatalogCaptureStatusDetail,
} from '@/lib/audioCatalogCapture';

const CAPTURE_LIMIT_OPTIONS = [100, 250, 500, 1_000, 5_000, 10_000, 50_000];
const CAPTURE_BATCH_SIZE = 20;

function formatEventBytes(bytes: number): string {
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

function CaptureStatCard({ icon: Icon, label, value, detail }: { icon: typeof Activity; label: string; value: string | number; detail: string }) {
  return <article className="min-w-0 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground"><span>{label}</span><Icon className="size-4 shrink-0 text-primary" aria-hidden="true" /></div>
    <p className="mt-3 break-words text-lg font-bold tracking-tight sm:text-xl">{value}</p>
    <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
  </article>;
}

export function AudioCatalogCapturePanel() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const [enabled, setEnabled] = useState(true);
  const [status, setStatus] = useState<AudioCatalogCaptureStatus>(EMPTY_AUDIO_CATALOG_CAPTURE_STATUS);
  const [captureLimit, setCaptureLimit] = useState<number | null>(DEFAULT_AUDIO_CATALOG_CAPTURE_LIMIT);
  const [catalogScanRequested, setCatalogScanRequested] = useState(false);
  const [progress, setProgress] = useState<AudioCatalogProgress | null>(null);
  const [savedCount, setSavedCount] = useState<SavedAudioCatalogCount | null>(() => readLastCompleteAudioCatalogCount());
  const [limitNotice, setLimitNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const { mutateAsync: publishLimit } = useLibraryPublish();
  const isAllowed = isAllowedAudioCatalogCaptureUser(user?.pubkey);

  // Everyone reads the shared limit: seed from the IndexedDB cache, then refresh from the relay.
  useEffect(() => {
    let active = true;
    void readCachedSharedLimit().then(cached => {
      if (active) loadCachedSharedCaptureLimit(cached);
    });
    const controller = new AbortController();
    void fetchSharedCaptureLimit(nostr, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
      .then(limit => {
        if (active && limit !== undefined) setSharedCaptureLimit(limit);
      })
      .catch(() => {
        // Keep the cached or default limit when the relay doesn't answer.
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [nostr]);
  const catalog = useQuery({
    queryKey: ['audio-catalog-relay-count', OSTRIFY_RELAY_URL],
    queryFn: ({ signal }) => countAudioCatalogEvents(nostr, signal, setProgress),
    enabled: catalogScanRequested && isAllowed,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  // Save only complete scans, so the readout on reload is never a partial total.
  useEffect(() => {
    if (!catalog.data?.complete) return;
    const value: SavedAudioCatalogCount = { total: catalog.data.total, estimatedBytes: catalog.data.estimatedBytes, checkedAt: catalog.dataUpdatedAt };
    writeLastCompleteAudioCatalogCount(value);
    setSavedCount(value);
  }, [catalog.data, catalog.dataUpdatedAt]);

  useEffect(() => {
    if (!isAllowed || !user) return;
    const pubkey = user.pubkey.toLowerCase();
    const refresh = (event?: Event) => {
      // The shared limit is announced with an empty detail, because it applies to everyone.
      if (event instanceof CustomEvent && event.detail !== '' && event.detail !== pubkey) return;
      setEnabled(isAudioCatalogCaptureEnabled(pubkey));
      setCaptureLimit(readAudioCatalogCaptureLimit(pubkey));
      setStatus(readAudioCatalogCaptureStatus(pubkey));
    };
    const handleStatus = (event: Event) => {
      const detail = (event as CustomEvent<AudioCatalogCaptureStatusDetail>).detail;
      if (detail.pubkey === '' || detail.pubkey === pubkey) setStatus(detail.status);
    };
    setStatus(readAudioCatalogCaptureStatus(pubkey));
    window.addEventListener(AUDIO_CATALOG_CAPTURE_ENABLED_EVENT, refresh);
    window.addEventListener(AUDIO_CATALOG_CAPTURE_LIMIT_EVENT, refresh);
    window.addEventListener(AUDIO_CATALOG_CAPTURE_STATUS_EVENT, handleStatus);
    refresh();
    return () => {
      window.removeEventListener(AUDIO_CATALOG_CAPTURE_ENABLED_EVENT, refresh);
      window.removeEventListener(AUDIO_CATALOG_CAPTURE_LIMIT_EVENT, refresh);
      window.removeEventListener(AUDIO_CATALOG_CAPTURE_STATUS_EVENT, handleStatus);
    };
  }, [isAllowed, user]);

  if (!isAllowed || !user) return null;

  const handleChange = (value: boolean) => {
    try {
      window.localStorage.setItem(audioCatalogCaptureEnabledKey(user.pubkey), String(value));
      setEnabled(value);
      window.dispatchEvent(new CustomEvent(AUDIO_CATALOG_CAPTURE_ENABLED_EVENT, { detail: user.pubkey.toLowerCase() }));
    } catch {
      setEnabled(false);
    }
  };

  const handleLimitChange = async (value: string) => {
    const limit = value === 'unlimited' ? null : Number(value);
    // Apply and cache locally first, so the change takes effect at once even if publishing fails.
    setSharedCaptureLimit(limit);
    setCaptureLimit(limit);
    void writeCachedSharedLimit(limit);
    setLimitNotice(null);
    try {
      await publishLimit({ kind: CAPTURE_LIMIT_KIND, content: JSON.stringify({ limit }), tags: sharedLimitTemplate(limit).tags, created_at: Math.floor(Date.now() / 1000) });
      setLimitNotice({ text: 'Shared limit updated for everyone.' });
    } catch {
      setLimitNotice({ text: 'Applied on this browser, but the shared limit could not be published. Try again.', error: true });
    }
  };

  const remaining = captureLimit === null ? null : Math.max(0, captureLimit - status.attempted);
  const limitDescription = captureLimit === null
    ? `Unlimited · ${CAPTURE_BATCH_SIZE} per discovery batch`
    : `${remaining?.toLocaleString()} of ${captureLimit.toLocaleString()} attempts remain this browser session · ${CAPTURE_BATCH_SIZE} per batch`;
  // The headline number is always a complete scan when one exists. Live progress and
  // partial results are described in the detail line instead of replacing it.
  const savedAt = savedCount ? new Date(savedCount.checkedAt).toLocaleString() : '';
  let catalogValue: string;
  let catalogDetail: string;
  if (catalog.isFetching) {
    const live = progress ? `Scanning relay · kind ${progress.kindIndex} of ${progress.totalKinds}` : 'Scanning relay…';
    if (savedCount) {
      catalogValue = savedCount.total.toLocaleString();
      catalogDetail = `${live} · showing last full scan from ${savedAt}`;
    } else {
      catalogValue = progress?.total ? `${progress.total.toLocaleString()}+` : 'Loading…';
      catalogDetail = `${live}${progress ? ` · ${progress.total.toLocaleString()} found so far` : ''}`;
    }
  } else if (catalog.data?.complete) {
    catalogValue = catalog.data.total.toLocaleString();
    catalogDetail = `Queryable audio events · ${formatEventBytes(catalog.data.estimatedBytes)} event data · checked ${new Date(catalog.dataUpdatedAt).toLocaleString()}`;
  } else if (catalog.data) {
    // Partial scan: keep the last full result as the headline when there is one.
    const partial = `${catalog.data.total.toLocaleString()}+ found · ${catalog.data.completedKinds} of ${catalog.data.totalKinds} kinds finished`;
    if (savedCount) {
      catalogValue = savedCount.total.toLocaleString();
      catalogDetail = `Latest refresh was partial (${partial}). Showing last full scan from ${savedAt}.`;
    } else {
      catalogValue = `${catalog.data.total.toLocaleString()}+`;
      catalogDetail = `At least this many queryable audio events · partial (${partial})`;
    }
  } else if (savedCount) {
    catalogValue = savedCount.total.toLocaleString();
    catalogDetail = `Last full scan · ${formatEventBytes(savedCount.estimatedBytes)} event data · checked ${savedAt}${catalog.isError ? ' · refresh failed' : ''}`;
  } else if (!catalogScanRequested) {
    catalogValue = 'Not scanned';
    catalogDetail = `Count queryable audio events on ${OSTRIFY_RELAY_URL}`;
  } else {
    catalogValue = 'Unavailable';
    catalogDetail = catalog.isError ? 'Relay did not respond in time. Try again.' : `Queryable audio events on ${OSTRIFY_RELAY_URL}`;
  }

  return (
    <section aria-labelledby="audio-catalog-capture-heading" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 id="audio-catalog-capture-heading" className="text-xl font-bold">Ostrify relay catalog</h3>
          <p className="text-sm text-muted-foreground">Current queryable audio events on the shared relay. When you browse, playable public Nostr audio events may be forwarded unchanged to this relay only. Events remain public and retain their original author; acceptance does not guarantee retention. External-catalog-only items and tracks explicitly hidden in Ostrify are not forwarded.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => { setProgress(null); if (catalogScanRequested) void catalog.refetch(); else setCatalogScanRequested(true); }} disabled={catalog.isFetching}>
          <RefreshCw className={`mr-2 size-4 ${catalog.isFetching ? 'animate-spin' : ''}`} />{catalog.data || savedCount ? 'Refresh count' : 'Count relay data'}
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-live="polite">
        <CaptureStatCard icon={Database} label="Queryable catalog events" value={catalogValue} detail={catalogDetail} />
        <CaptureStatCard icon={CheckCircle2} label="Relay accepted this session" value={status.captured.toLocaleString()} detail="Forwarded original signed events" />
        <CaptureStatCard icon={Activity} label="Relay failures this session" value={status.failed.toLocaleString()} detail="Rejections and connection failures; browsing continues" />
        <article className="min-w-0 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground"><span>Browser-session limit</span><HardDrive className="size-4 shrink-0 text-primary" aria-hidden="true" /></div>
          <Select value={captureLimit === null ? 'unlimited' : String(captureLimit)} onValueChange={handleLimitChange}>
            <SelectTrigger className="mt-3 h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CAPTURE_LIMIT_OPTIONS.map(limit => <SelectItem key={limit} value={String(limit)}>{limit.toLocaleString()} events</SelectItem>)}
              <SelectItem value="unlimited">Unlimited</SelectItem>
            </SelectContent>
          </Select>
          <p className="mt-1 text-xs text-muted-foreground">{limitDescription}</p>
          <p role="status" className={`mt-2 text-xs ${limitNotice?.error ? 'text-destructive' : 'text-muted-foreground'}`}>
            {limitNotice?.text ?? 'This limit applies to everyone who browses Ostrify.'}
          </p>
        </article>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card p-4 sm:p-5">
        <div className="space-y-1">
          <h4 className="font-semibold">Capture controls · allowlisted accounts only</h4>
          <p className="text-sm text-muted-foreground">Capture runs automatically during browsing for everyone. This switch pauses forwarding in this browser. {status.lastMessage}</p>
          {status.lastFailure && <p className="text-xs text-destructive" role="status">Latest failure: {status.lastFailure}</p>}
          <p className="text-xs text-muted-foreground">No event is re-signed and no new user-authored record is created. An event is accepted by this relay as-is, in its original publisher’s name; acceptance does not guarantee retention.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Switch id="audio-catalog-capture" checked={enabled} onCheckedChange={handleChange} />
          <Label htmlFor="audio-catalog-capture">{enabled ? 'On' : 'Off'}</Label>
        </div>
      </div>
      {catalog.data && !catalog.data.complete && <p className="text-xs text-muted-foreground">Partial scan: {catalog.data.completedKinds} of {catalog.data.totalKinds} event kinds completed ({catalog.data.issues.join(', ')}). The count and event-data size are lower bounds; try refreshing when the relay is available.</p>}
    </section>
  );
}
