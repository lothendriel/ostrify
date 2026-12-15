import { RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { relayDomain } from "@/lib/relayDomain";

export interface PageStatusIssue {
  /** Short description shown in the popover, e.g. "3 relays didn't respond". */
  label: string;
  /** Relay URLs affected by this issue. Shown as short domain names. */
  relays?: string[];
}

interface PageStatusBadgeProps {
  /** Issues currently affecting this page. The badge is hidden when empty. */
  issues: PageStatusIssue[];
  /** Refetches the page's data. */
  onRetry: () => void;
  /** True while a retry is in progress. */
  isRetrying?: boolean;
  /** Count shown in the badge. Defaults to issues.length. */
  count?: number;
  /** Shows a link to relay settings in the popover, for relay-related issues. */
  showRelaySettingsLink?: boolean;
  className?: string;
}

/**
 * Compact amber status pill for page headers. Shows how many sources
 * did not respond. Clicking it lists the issues and offers a single
 * "Try again" action that reloads the page's data.
 */
export function PageStatusBadge({ issues, onRetry, isRetrying = false, count, showRelaySettingsLink = false, className }: PageStatusBadgeProps) {
  if (issues.length === 0) return null;

  const total = count ?? issues.length;
  const badgeText = `${total} ${total === 1 ? "issue" : "issues"}`;
  const ariaLabel = `${badgeText}. Show details.`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="status"
          aria-label={ariaLabel}
          className={`inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-600 transition-colors hover:bg-amber-500/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary dark:text-amber-300 ${className ?? ""}`}
        >
          <span aria-hidden="true" className="size-2 rounded-full bg-amber-500" />
          {badgeText}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 text-sm">
        <p className="font-semibold">Some results may be incomplete</p>
        <ul className="mt-2 space-y-2 text-muted-foreground">
          {issues.map(issue => (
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
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-3 w-full"
          disabled={isRetrying}
          onClick={onRetry}
        >
          <RefreshCw aria-hidden="true" className={`size-4 ${isRetrying ? "animate-spin" : ""}`} />
          {isRetrying ? "Trying again…" : "Try again"}
        </Button>
        {showRelaySettingsLink && <Link to="/settings" className="mt-2 block text-center text-xs font-medium text-primary hover:underline">Relay settings</Link>}
      </PopoverContent>
    </Popover>
  );
}
