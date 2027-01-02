import { useQuery } from "@tanstack/react-query";
import { NIP98, type NostrEvent } from "@nostrify/nostrify";
import { N64 } from "@nostrify/nostrify/utils";
import type { NUser } from "@nostrify/react/login";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { USAGE_AUTH_MAX_AGE_SECONDS, USAGE_SUMMARY_PATH, USAGE_TIME_ZONE_HEADER, parseUsageSummary, usageDeviceTimeZone, type UsageSummary } from "@/lib/usageProtocol";

/**
 * The usage totals for the moderator dashboard.
 *
 * The Worker answers only a moderator's signed request (NIP-98): an event that names the exact
 * address of the summary and a GET. The dashboard asks the signer for one such event and reuses
 * it for most of the time the Worker accepts it, so the signer is asked about once per 12 hours
 * per browser, not on every refresh. The saved request is kept per account.
 *
 * Each request also names the time zone of this device in a header, and the Worker counts dates
 * and hours in that zone. The header is not part of the signed address, so one saved request
 * serves every time zone.
 */

const SAVED_REQUEST_KEY = "ostrify:usage-reader-request";

/** Minutes before the Worker would refuse the saved request that the dashboard stops reusing it. */
const REUSE_MARGIN_SECONDS = 15 * 60;

interface SavedReaderRequest {
  token: string;
  /** When the event was signed, by this browser's clock, in milliseconds. */
  signedAt: number;
  pubkey: string;
}

function readStorage(key: string): string | undefined {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function isSavedReaderRequest(value: unknown, pubkey: string): value is SavedReaderRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.token === "string" && record.token.length > 0
    && typeof record.signedAt === "number" && Number.isFinite(record.signedAt)
    && record.pubkey === pubkey;
}

function readSavedReaderRequest(pubkey: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readStorage(SAVED_REQUEST_KEY) ?? "null");
  } catch {
    return undefined;
  }
  if (!isSavedReaderRequest(value, pubkey)) return undefined;
  const ageSeconds = (Date.now() - value.signedAt) / 1000;
  return ageSeconds >= 0 && ageSeconds < USAGE_AUTH_MAX_AGE_SECONDS - REUSE_MARGIN_SECONDS ? value.token : undefined;
}

function saveReaderRequest(request: SavedReaderRequest): void {
  try {
    localStorage.setItem(SAVED_REQUEST_KEY, JSON.stringify(request));
  } catch {
    // Without storage the signer is asked again whenever the dashboard reloads.
  }
}

function clearSavedReaderRequest(): void {
  try {
    localStorage.removeItem(SAVED_REQUEST_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}

function summaryUrl(): string {
  return new URL(USAGE_SUMMARY_PATH, window.location.origin).href;
}

/** A fresh signed request from the moderator's signer. */
async function signReaderRequest(user: NUser): Promise<string> {
  const template = await NIP98.template(new Request(summaryUrl(), { method: "GET" }));
  const event: NostrEvent = await user.signer.signEvent(template);
  const token = N64.encodeEvent(event);
  saveReaderRequest({ token, signedAt: Date.now(), pubkey: user.pubkey });
  return token;
}

/** The saved request while the Worker still accepts it, and a fresh signed one otherwise. */
async function readerRequest(user: NUser): Promise<Request> {
  const request = new Request(summaryUrl(), { method: "GET", cache: "no-store" });
  request.headers.set("Authorization", `Nostr ${readSavedReaderRequest(user.pubkey) ?? await signReaderRequest(user)}`);
  // Read afresh for every request, so that the totals follow a change of this device's time zone.
  const timeZone = usageDeviceTimeZone();
  if (timeZone) request.headers.set(USAGE_TIME_ZONE_HEADER, timeZone);
  return request;
}

async function readSummary(response: Response): Promise<UsageSummary> {
  if (response.status === 401) throw new Error("The signed request for the usage totals was refused. Approve a new request in your signer.");
  if (response.status === 403) throw new Error("This account cannot read usage totals.");
  if (!response.ok) throw new Error("The usage totals could not be loaded.");
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const summary = parseUsageSummary(body);
  if (!summary) throw new Error("The usage totals came back in a form this app does not understand.");
  return summary;
}

/** Loads the usage totals for the signed-in moderator and keeps them fresh while the page is open. */
export function useUsageSummary(enabled = true) {
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ["usage-summary", user?.pubkey],
    enabled: enabled && !!user,
    // Counts move all day; a hidden tab pauses this, as queries do by default.
    refetchInterval: 60_000,
    staleTime: 30_000,
    // Only a failed connection is worth an immediate second try.
    retry: (failures, error) => failures < 1 && error instanceof TypeError,
    queryFn: async (context) => {
      if (!user) throw new Error("Sign in with a moderator account to read usage totals.");
      const response = await fetch(await readerRequest(user), { signal: context.signal });
      if (response.status === 401 && readSavedReaderRequest(user.pubkey)) {
        // The saved request was refused although it should still be valid, most likely because
        // this browser's clock differs from the server's. Sign a new one and try once more.
        clearSavedReaderRequest();
        return readSummary(await fetch(await readerRequest(user), { signal: context.signal }));
      }
      return readSummary(response);
    },
  });
}

/** A sentence for the dashboard when the totals could not be loaded. */
export function usageSummaryErrorMessage(error: unknown): string {
  if (error instanceof TypeError) return "The usage totals could not be reached. Check your connection and try again.";
  if (error instanceof Error && error.message) return error.message;
  return "The usage totals could not be loaded.";
}
