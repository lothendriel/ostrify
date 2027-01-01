import {
  USAGE_CHECKIN_PATH,
  USAGE_FORGET_PATH,
  isUsageVisitorId,
  type UsageCheckIn,
  type UsagePlatform,
  type UsageSection,
} from "@/lib/usageProtocol";

/**
 * Anonymous usage reporting from this browser.
 *
 * While the app is open it tells the Worker every few minutes that this browser is active (see
 * `usageProtocol.ts` for exactly what that may contain). The browser keeps a random ID of its own
 * making and a preference to turn reporting off. Nothing here reads an account, and no signer is
 * ever involved.
 */

/** Check-ins while the app is visible. */
export const USAGE_VISIBLE_INTERVAL_MS = 4 * 60_000;
/** Check-ins while the app is hidden and audio is still playing. */
export const USAGE_HIDDEN_PLAYING_INTERVAL_MS = 8 * 60_000;
/** Shortest time between two check-ins, however many changes ask for one. */
export const USAGE_MIN_GAP_MS = 60_000;

const PREFERENCE_KEY = "ostrify:usage-reporting";
const VISITOR_KEY = "ostrify:usage-visitor";
const FORGET_PENDING_KEY = "ostrify:usage-forget-pending";

/** What a check-in says about this browser, apart from its random ID. */
export interface UsageFacts {
  platform: UsagePlatform;
  section: UsageSection;
  signedIn: boolean;
  playing: boolean;
}

/** Reporting is on unless this browser turned it off. If the preference cannot be read, nothing is sent. */
export function readUsageReportingEnabled(): boolean {
  try {
    return localStorage.getItem(PREFERENCE_KEY) !== "false";
  } catch {
    return false;
  }
}

/**
 * Saves the preference for this browser. Turning reporting off also marks that the Worker should
 * forget this browser's earlier check-ins; the reporting component sends that request.
 */
export function writeUsageReportingEnabled(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.removeItem(PREFERENCE_KEY);
      localStorage.removeItem(FORGET_PENDING_KEY);
    } else {
      localStorage.setItem(PREFERENCE_KEY, "false");
      localStorage.setItem(FORGET_PENDING_KEY, "true");
    }
  } catch {
    throw new Error("Could not save the usage setting in this browser.");
  }
}

/** Whether an earlier request to forget this browser is still waiting to be sent. */
export function readPendingUsageForget(): boolean {
  try {
    return localStorage.getItem(FORGET_PENDING_KEY) === "true";
  } catch {
    return false;
  }
}

function writePendingUsageForget(pending: boolean): void {
  try {
    if (pending) localStorage.setItem(FORGET_PENDING_KEY, "true");
    else localStorage.removeItem(FORGET_PENDING_KEY);
  } catch {
    // Without storage the request is not remembered; the rows go with the 90-day cleanup.
  }
}

/**
 * The random ID of this browser, made up on first use. It is 16 random bytes and is unrelated to
 * any account. Undefined when it cannot be made or kept, in which case nothing is reported.
 */
export function readUsageVisitorId(): string | undefined {
  try {
    const stored = localStorage.getItem(VISITOR_KEY);
    if (isUsageVisitorId(stored)) return stored;
    if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") return undefined;
    const created = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(VISITOR_KEY, created);
    return created;
  } catch {
    return undefined;
  }
}

/** Check-ins are sent only to the https site. A local development or test page has no Worker to receive them. */
function reportingAvailable(): boolean {
  return window.location.protocol === "https:";
}

/** Reports still on their way to the Worker. The forget request waits for these (see `forgetUsage`). */
let postsInFlight = 0;

/** Sends a small JSON body to the Worker and tells whether it was accepted. */
async function postUsage(path: string, body: unknown): Promise<boolean> {
  if (!reportingAvailable()) return false;
  postsInFlight += 1;
  try {
    const response = await fetch(path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      // A check-in sent as the app closes is allowed to finish after the page is gone.
      keepalive: true,
      // No cookies travel with a check-in, and no page address as referrer.
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    postsInFlight -= 1;
  }
}

/** Reports that this browser is active. The Worker adds the time and the country itself. */
export async function sendUsageCheckIn(visitor: string, facts: UsageFacts): Promise<boolean> {
  const checkIn: UsageCheckIn = { v: 1, visitor, ...facts };
  return postUsage(USAGE_CHECKIN_PATH, checkIn);
}

/**
 * Asks the Worker to delete this browser's check-ins after reporting was turned off. A request
 * that does not get through is remembered, and tried again the next time the app starts.
 */
export async function forgetUsage(): Promise<void> {
  const visitor = readUsageVisitorId();
  // Without an ID nothing was ever sent, and a page that cannot report cannot forget either.
  if (!visitor || !reportingAvailable()) {
    writePendingUsageForget(false);
    return;
  }
  // A check-in that left just before reporting was turned off could otherwise arrive after this
  // request and put today's row back. Each one still on its way gives up within ten seconds.
  const settleBy = Date.now() + 12_000;
  while (postsInFlight > 0 && Date.now() < settleBy) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  writePendingUsageForget(!(await postUsage(USAGE_FORGET_PATH, { v: 1, visitor })));
}
