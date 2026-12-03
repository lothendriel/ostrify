/**
 * Ostrify's own CORS proxy, served by the project Worker (`/api/proxy`).
 * Used only when a publisher or catalog blocks direct browser requests.
 * Override with VITE_CORS_PROXY_URL for a different deployment.
 */
const CORS_PROXY_URL = (import.meta.env.VITE_CORS_PROXY_URL ?? "https://ostrify.lothendriel.workers.dev/api/proxy").replace(/\/$/, "");

/** Returns a proxied URL that fetches `target` through Ostrify's Worker. */
export function corsProxyUrl(target: string | URL): string {
  return `${CORS_PROXY_URL}?url=${encodeURIComponent(target.toString())}`;
}
