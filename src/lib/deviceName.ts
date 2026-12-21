/**
 * Human-readable names for the browsers on this account. The name is derived only from the user
 * agent string, so it can be tested without a browser.
 */
export const UNKNOWN_DEVICE_NAME = "This browser";
export const UNKNOWN_PEER_NAME = "Another browser";

interface BrowserPlatform {
  browser?: string;
  platform?: string;
}

function detectBrowser(ua: string): string | undefined {
  // Order matters: Edge and Opera include Chrome, Chrome includes Safari, and iOS Chrome (CriOS)
  // includes Safari. Check the most specific token first.
  if (/\bEdg(?:e|A|iOS)?\//.test(ua)) return "Edge";
  if (/\bOPR\/|\bOpera\//.test(ua)) return "Opera";
  if (/\b(?:Firefox|FxiOS)\//.test(ua)) return "Firefox";
  if (/\b(?:Chrome|CriOS)\//.test(ua)) return "Chrome";
  if (/\bSafari\//.test(ua)) return "Safari";
  return undefined;
}

function detectPlatform(ua: string): string | undefined {
  // iOS user agents say "like Mac OS X", so check iOS first.
  if (/\biPhone\b/.test(ua)) return "iPhone";
  if (/\biPad\b/.test(ua)) return "iPad";
  if (/\biPod\b/.test(ua)) return "iPod";
  if (/\bAndroid\b/.test(ua)) return "Android";
  if (/\bCrOS\b/.test(ua)) return "ChromeOS";
  if (/\bWindows NT\b/.test(ua)) return "Windows";
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return "macOS";
  if (/\bLinux\b/.test(ua)) return "Linux";
  return undefined;
}

function parseUserAgent(ua: string): BrowserPlatform {
  return { browser: detectBrowser(ua), platform: detectPlatform(ua) };
}

/** Name for this browser, for example "Chrome on Linux". Pure when given a user agent string. */
export function deviceDisplayName(userAgent?: string): string {
  const ua = userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (!ua) return UNKNOWN_DEVICE_NAME;
  const { browser, platform } = parseUserAgent(ua);
  if (browser && platform) return `${browser} on ${platform}`;
  if (browser) return browser;
  return UNKNOWN_DEVICE_NAME;
}

/** Name to show for a peer, falling back when the peer did not send one. */
export function peerDisplayName(peerNames: Record<string, string> | undefined, peerId: string): string {
  const name = peerNames?.[peerId]?.trim();
  return name ? name : UNKNOWN_PEER_NAME;
}
