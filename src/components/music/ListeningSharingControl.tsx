import { useEffect, useId, useState } from 'react';
import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';
import { LISTENING_STATUS_CLEAR_RESULT_EVENT, useListeningSharing, type ListeningStatusClearResult } from '@/hooks/useListeningSharing';

/**
 * The per-account listening-activity switch (NIP-38 `d: music`). Sharing is off until it is turned on,
 * and every place that offers it uses this control so the copy and the failure reporting stay the same.
 * `compact` fits the party room, where it sits among the playback controls.
 */
export function ListeningSharingControl({ user, compact = false }: {
  user: ReturnType<typeof useCurrentUser>['user'];
  /** Tighter layout for use inside a room, with a one-line explanation. */
  compact?: boolean;
}) {
  const sharing = useListeningSharing();
  const { toast } = useToast();
  const [clearResult, setClearResult] = useState<ListeningStatusClearResult | null>(null);
  const id = useId();

  useEffect(() => {
    const handleClearResult = (event: Event) => {
      const result = (event as CustomEvent<ListeningStatusClearResult>).detail;
      setClearResult(result);
      if (result.state === 'failed') {
        toast({ title: 'Status clearing update failed', description: 'Sharing is off in Ostrify, but an earlier public status may remain visible until it expires.', variant: 'destructive' });
      }
    };
    window.addEventListener(LISTENING_STATUS_CLEAR_RESULT_EVENT, handleClearResult);
    return () => window.removeEventListener(LISTENING_STATUS_CLEAR_RESULT_EVENT, handleClearResult);
  }, [toast]);

  const status = !user ? 'Sign in to manage sharing' : sharing.enabled ? 'Public on Nostr' : 'Sharing off';
  const on = !!user && sharing.enabled;

  return <div className={compact ? 'rounded-lg border border-primary/30 bg-primary/5 p-3' : 'mb-4 rounded-xl border border-primary/30 bg-primary/5 p-3'}>
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-semibold">Listening activity</label>
        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden="true" className={`size-2 rounded-full ${on ? 'bg-emerald-500' : 'bg-muted-foreground'}`} />
          <span id={`${id}-description`}>{status}</span>
          <Popover>
            <PopoverTrigger asChild><button type="button" aria-label="About listening privacy" className="rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"><Info className="size-3.5" /></button></PopoverTrigger>
            <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] space-y-2 text-xs leading-relaxed">
              <p className="font-semibold text-foreground">Listening privacy</p>
              <p>Sharing is off by default and saved per account on this device. When enabled, your current track or video is public on Nostr, including to people who do not use Ostrify.</p>
              <p>Turning sharing off stops new statuses and attempts a clearing update. An earlier status may remain visible until it expires, and relays or clients may retain older copies.</p>
              {compact && <p>In a party room this publishes what you are playing, whether you follow the host or listen on your own.</p>}
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-description`}
        checked={sharing.enabled}
        disabled={!user}
        className="data-[state=checked]:bg-emerald-600"
        onCheckedChange={value => {
          try {
            setClearResult(null);
            sharing.setEnabled(value);
            toast({
              title: value ? 'Listening activity sharing enabled' : 'Sharing is off in Ostrify',
              description: value ? 'Your current track or video may be published publicly.' : 'Ostrify is attempting to publish a clearing update; this does not confirm that relays removed an earlier status.',
            });
          } catch (error) {
            toast({ title: 'Could not update listening privacy', description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
          }
        }}
      />
    </div>
    {compact && !sharing.enabled && <p className="mt-2 text-xs text-muted-foreground">Turn this on to appear in friends&apos; Listening Now while you listen here.</p>}
    {!sharing.enabled && clearResult?.state === 'pending' && <p role="status" className="mt-2 text-xs text-muted-foreground">Publishing a clearing update…</p>}
    {!sharing.enabled && clearResult?.state === 'published' && <p role="status" className="mt-2 text-xs text-muted-foreground">Clearing update accepted; older copies may remain.</p>}
    {!sharing.enabled && clearResult?.state === 'failed' && <p role="alert" className="mt-2 text-xs text-destructive">Clearing failed; an earlier status may remain visible. {clearResult.message}</p>}
  </div>;
}
