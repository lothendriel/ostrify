import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { relayDomain } from "@/lib/relayDomain";
import { resetRelayHealthFor, relayHealthSnapshot } from "@/lib/relayHealth";

export interface PageStatusIssue {
  /** Short description shown in the popover, e.g. "3 relays didn't respond". */
  label: string;
  /** Relay URLs affected by this issue. Shown as short domain names. */
  relays?: string[];
}

interface PageStatusBadgeProps {
  /** Issues currently affecting this page. The badge is hidden when empty. */
  issues: PageStatusIssue[];
  /**
   * Refetches the page's data. Return the pending refetch(es) when possible so the
   * badge can report when the retry has actually finished.
   */
  onRetry: () => void | Promise<unknown>;
  /** True while a retry is in progress. */
  isRetrying?: boolean;
  /** Count shown in the badge. Defaults to the number of distinct issues. */
  count?: number;
  /** Shows a link to relay settings in the popover, for relay-related issues. */
  showRelaySettingsLink?: boolean;
  className?: string;
}

/** Combine issues with the same label and collect each relay once. */
function mergeIssues(issues: PageStatusIssue[]): PageStatusIssue[] {
  const merged = new Map<string, PageStatusIssue>();
  for (const issue of issues) {
    const relays = issue.relays?.length ? [...new Set(issue.relays)] : undefined;
    const existing = merged.get(issue.label);
    if (!existing) {
      merged.set(issue.label, { label: issue.label, relays });
    } else if (relays) {
      existing.relays = [...new Set([...(existing.relays ?? []), ...relays])];
    }
  }
  return [...merged.values()];
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return !!value && (typeof value === "object" || typeof value === "function") && typeof (value as { then?: unknown }).then === "function";
}

/**
 * Compact amber status pill for page headers. Shows how many sources
 * did not respond. Clicking it lists the issues and offers a single
 * "Try again" action that reloads the page's data.
 *
 * A retry starts every source at once, gives relays that were cooling down a full
 * check, ignores duplicate clicks, and waits for the callback's promise (when one
 * is returned) before reporting that issues still remain.
 */
export function PageStatusBadge({ issues, onRetry, isRetrying = false, count, showRelaySettingsLink = false, className }: PageStatusBadgeProps) {
  const merged = useMemo(() => mergeIssues(issues), [issues]);
  const relayUrls = useMemo(() => [...new Set(merged.flatMap(issue => issue.relays ?? []))], [merged]);
  const issueKey = useMemo(
    () => merged.map(issue => `${issue.label}\u0000${(issue.relays ?? []).join("\u0000")}`).join("\u0001"),
    [merged],
  );

  const [attempt, setAttempt] = useState<"idle" | "running" | "finished">("idle");
  const [finishedFor, setFinishedFor] = useState<string>();
  const runningRef = useRef(false);
  const attemptRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runningRef.current = false;
      attemptRef.current += 1;
    };
  }, []);

  if (merged.length === 0) return null;

  const busy = attempt === "running" || isRetrying;
  const total = count ?? merged.length;
  const badgeText = `${total} ${total === 1 ? "issue" : "issues"}`;
  const ariaLabel = `${badgeText}. Show details.`;
  const stillFailing = attempt === "finished" && finishedFor === issueKey && !busy;

  const retry = async () => {
    if (runningRef.current || isRetrying) return;
    runningRef.current = true;
    const run = ++attemptRef.current;
    const key = issueKey;
    setAttempt("running");
    setFinishedFor(undefined);
    // Failed relays may still be in cooldown; an explicit retry must check them
    // normally instead of skipping or cutting them short as dormant. Cooling relays
    // are cleared too, since pages often report relay problems without naming them.
    const coolingRelays = [...relayHealthSnapshot()].flatMap(([key, entry]) => entry.cooldownUntil > Date.now() ? [key] : []);
    resetRelayHealthFor([...relayUrls, ...coolingRelays]);
    try {
      const result = onRetry();
      if (isPromiseLike(result)) {
        await result;
      } else {
        // Query refetches flag themselves as fetching shortly after starting.
        // Yield once so the button cannot fire twice and busy state can catch up.
        await new Promise<void>(resolve => { window.setTimeout(resolve, 0); });
      }
    } catch {
      // Remaining issues stay listed; the page keeps any data it already had.
    }
    if (!mountedRef.current || attemptRef.current !== run) return;
    runningRef.current = false;
    setAttempt("finished");
    setFinishedFor(key);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="status"
          aria-label={ariaLabel}
          aria-busy={busy}
          className={`inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-600 transition-colors hover:bg-amber-500/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary dark:text-amber-300 ${className ?? ""}`}
        >
          <span aria-hidden="true" className={`size-2 rounded-full bg-amber-500 ${busy ? "animate-pulse motion-reduce:animate-none" : ""}`} />
          {badgeText}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 text-sm">
        <p className="font-semibold">Some results may be incomplete</p>
        <ul className="mt-2 space-y-2 text-muted-foreground">
          {merged.map(issue => (
            <li key={issue.label}>
              <span className="block">{issue.label}</span>
              {issue.relays && issue.relays.length > 0 && (
                <ul className="mt-1 flex flex-wrap gap-1">
                  {issue.relays.map(relay => (
                    <li key={relay} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs" title={relay}>{relayDomain(relay)}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
        {busy && <p role="status" className="mt-3 text-xs text-muted-foreground">Checking the affected sources again…</p>}
        {stillFailing && <p role="status" className="mt-3 text-xs text-muted-foreground">Some issues are still present after checking again.</p>}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-3 w-full"
          disabled={busy}
          aria-busy={busy}
          onClick={() => void retry()}
        >
          <RefreshCw aria-hidden="true" className={`size-4 ${busy ? "animate-spin" : ""}`} />
          {busy ? "Trying again…" : "Try again"}
        </Button>
        {showRelaySettingsLink && <Link to="/settings" className="mt-2 block text-center text-xs font-medium text-primary hover:underline">Relay settings</Link>}
      </PopoverContent>
    </Popover>
  );
}
