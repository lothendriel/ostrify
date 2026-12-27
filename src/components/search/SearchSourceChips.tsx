import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import type { SearchSourceStatus } from '@/hooks/useSearchSources';
import { relayDomain } from '@/lib/relayDomain';
import { cn } from '@/lib/utils';

/** A compact status line for every search source: how many matches, still searching, or unavailable. */
export function SearchSourceChips({ sources, onRetry, retrying }: {
  sources: SearchSourceStatus[];
  /** Retries one source's failed queries. */
  onRetry: (source: SearchSourceStatus) => void;
  retrying: boolean;
}) {
  const answered = sources.filter(source => !source.isError && !source.isLoading).length;
  const unavailable = sources.filter(source => source.isError).length;
  return <div>
    <ul aria-label="Search sources" className="flex flex-wrap gap-2">
      {sources.map(source => {
        const state = source.isError ? 'error' : source.isLoading ? 'loading' : 'ok';
        const label = source.isError
          ? `${source.label} is unavailable right now`
          : source.isLoading ? `${source.label} is searching`
          : `${source.label}: ${source.count} ${source.count === 1 ? 'match' : 'matches'}${source.detail ? `, ${source.detail}` : ''}`;
        const className = cn('inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors',
          state === 'error' ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'border-border bg-background',
          state === 'error' && 'hover:bg-amber-500/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary');
        const content = <>
          {state === 'loading' && <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          {state === 'error' && <AlertTriangle className="size-3" aria-hidden="true" />}
          <span className="truncate">{source.label}</span>
          {state !== 'loading' && !source.isError && <span className="tabular-nums text-foreground/70">{source.count}</span>}
          {state === 'error' && <RefreshCw className={cn('size-3', retrying && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />}
        </>;
        return <li key={source.id} className="min-w-0">
          {source.isError
            ? <button type="button" className={className} onClick={() => onRetry(source)} aria-label={`${label}. Retry`} disabled={retrying}>{content}</button>
            : <span className={className} title={source.failedRelays.length ? `Didn’t respond: ${source.failedRelays.map(relayDomain).join(', ')}` : source.detail}>{content}</span>}
        </li>;
      })}
    </ul>
    <p className="sr-only" aria-live="polite">
      {unavailable > 0 ? `${answered} of ${sources.length} sources answered. ${unavailable} unavailable.` : `${sources.length} sources answered.`}
    </p>
  </div>;
}
