import type { NostrEvent } from "@nostrify/nostrify";
import type { BlossomServerMetadata } from "@/contexts/AppContext";
import { sanitizeUrl } from "@/lib/sanitize";

/** Normalize a Blossom server URL for deduplication (lowercase, strip trailing slashes). */
function normalizeUrl(url: string): string {
  return url.toLowerCase().replace(/\/+$/, "");
}

/** Parse a kind 10063 Blossom server list event into validated server URLs. */
export function parseBlossomServerList(event: NostrEvent): string[] {
  return event.tags.flatMap(([name, url]) => {
    const safe = name === "server" ? sanitizeUrl(url) : undefined;
    return safe ? [safe] : [];
  });
}

/**
 * App default Blossom servers used as a fallback when the user has no kind 10063
 * server list, and optionally merged with user servers via `useAppBlossomServers`.
 */
export const APP_BLOSSOM_SERVERS: BlossomServerMetadata = {
  servers: [
    "https://blossom.ditto.pub/",
    "https://blossom.dreamith.to/",
    "https://blossom.primal.net/",
  ],
  updatedAt: 0,
};

/**
 * Get the effective Blossom server list based on user settings.
 *
 * The locally selected primary is first when it is enabled. Otherwise the
 * existing default-first order is retained, with personal server order preserved.
 */
export function getEffectiveBlossomServers(
  userMeta: BlossomServerMetadata,
  useAppBlossomServers: boolean,
  primaryServer?: string,
): string[] {
  const servers = deduplicateServers([
    ...(useAppBlossomServers ? APP_BLOSSOM_SERVERS.servers : []),
    ...userMeta.servers,
  ]);
  const primaryIndex = primaryServer
    ? servers.findIndex(server => normalizeUrl(server) === normalizeUrl(primaryServer))
    : -1;
  if (primaryIndex > 0) {
    const [primary] = servers.splice(primaryIndex, 1);
    servers.unshift(primary);
  }
  return servers;
}

/** Deduplicate servers by normalized URL, preserving order. */
function deduplicateServers(servers: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of servers) {
    const safe = sanitizeUrl(url);
    if (!safe) continue;
    const normalized = normalizeUrl(safe);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(safe);
    }
  }
  return result;
}
