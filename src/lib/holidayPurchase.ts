import { HOLIDAY_PRICE_USD } from '@/lib/colorThemes';
import { corsProxyUrl } from '@/lib/corsProxy';
import { proxyResponseError } from '@/lib/httpErrors';
import { decodeBolt11, invoiceExpiresAt } from '@/lib/bolt11';
import { requestLnurlInvoice } from '@/lib/lnurlInvoice';
import { resolveLnurlPay } from '@/lib/lnurlPay';

/** Lightning address that receives holiday theme payments. */
export const HOLIDAY_RECIPIENT_ADDRESS = 'Gavriellecondor35-026d@blitzwalletapp.com';

const PRICE_URL = 'https://mempool.space/api/v1/prices';
const PENDING_KEY = 'ostrify-holiday-pending-purchase';

/** An invoice that has been created but not yet confirmed as paid. */
export interface PendingPurchase {
  themeId: string;
  invoice: string;
  verifyUrl: string;
  sats: number;
  createdAt: number;
  /** When the invoice stops being payable, in Unix milliseconds. Absent on purchases saved before this field existed. */
  expiresAt?: number;
}

const PURCHASE_REQUEST_TIMEOUT_MS = 15_000;

/** Fetches a URL directly, falling back to the CORS proxy when the browser blocks the request. */
async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const requestInit: RequestInit = { ...init, signal: AbortSignal.timeout(PURCHASE_REQUEST_TIMEOUT_MS) };
  let response: Response;
  let usedProxy = false;
  try {
    response = await fetch(url, requestInit);
  } catch (error) {
    // A timeout means the service is slow, not blocked; retrying through the proxy would just wait again.
    if (error instanceof DOMException && error.name === 'TimeoutError') throw new Error('The payment service took too long to respond. Try again.', { cause: error });
    usedProxy = true;
    response = await fetch(corsProxyUrl(url), requestInit);
  }
  if (!response.ok) throw usedProxy ? proxyResponseError(response, `Request failed (${response.status}).`) : new Error(`Request failed (${response.status}).`);
  try {
    return (await response.json()) as T;
  } catch (error) {
    throw new Error('The payment service returned an unreadable response. Try again.', { cause: error });
  }
}

/** Converts the US dollar price into sats at the current Bitcoin rate from mempool.space. */
export async function quoteHolidayThemeSats(): Promise<{ sats: number; usdPerBtc: number }> {
  const prices = await fetchJson<{ USD?: number }>(PRICE_URL);
  if (!prices.USD || prices.USD <= 0) throw new Error('The Bitcoin rate is unavailable right now. Try again shortly.');
  const sats = Math.ceil((HOLIDAY_PRICE_USD / prices.USD) * 100_000_000);
  return { sats, usdPerBtc: prices.USD };
}

/**
 * Creates a Lightning invoice for the given number of sats through the recipient's Lightning address.
 *
 * The invoice is checked against the quoted amount and the payment address's metadata before it is
 * shown, and must come with an HTTPS verify URL, because the unlock is granted on that confirmation.
 */
export async function createHolidayInvoice(sats: number): Promise<{ invoice: string; verifyUrl: string; expiresAt: number }> {
  const params = await resolveLnurlPay({ lud16: HOLIDAY_RECIPIENT_ADDRESS }, AbortSignal.timeout(PURCHASE_REQUEST_TIMEOUT_MS));
  const msats = sats * 1000;
  if (msats < params.minSendable) throw new Error('The payment amount is below this wallet’s minimum.');
  if (msats > params.maxSendable) throw new Error('The payment amount is above this wallet’s maximum.');

  const result = await requestLnurlInvoice({
    callback: params.callback,
    amountMsat: msats,
    commitments: [params.metadata],
    fetchOptions: { attemptTimeoutMs: PURCHASE_REQUEST_TIMEOUT_MS },
  });
  if (!result.verifyUrl) throw new Error('This payment address cannot confirm payments privately, so purchases are unavailable.');
  return { invoice: result.pr, verifyUrl: result.verifyUrl, expiresAt: invoiceExpiresAt(result.decoded) };
}

/** Asks the wallet whether the invoice has been paid. */
export async function isInvoiceSettled(verifyUrl: string): Promise<boolean> {
  const result = await fetchJson<{ settled?: boolean }>(verifyUrl);
  return result.settled === true;
}

/**
 * When a pending purchase's invoice expires, in Unix milliseconds. Older saved
 * purchases did not store the expiry, so it is decoded from the invoice then.
 */
export function pendingPurchaseExpiresAt(purchase: Pick<PendingPurchase, 'invoice' | 'expiresAt'>): number | null {
  if (typeof purchase.expiresAt === 'number') return purchase.expiresAt;
  try {
    return invoiceExpiresAt(decodeBolt11(purchase.invoice));
  } catch {
    return null;
  }
}

export function loadPendingPurchase(): PendingPurchase | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    return raw ? (JSON.parse(raw) as PendingPurchase) : null;
  } catch {
    return null;
  }
}

export function savePendingPurchase(purchase: PendingPurchase | null): void {
  try {
    if (purchase) localStorage.setItem(PENDING_KEY, JSON.stringify(purchase));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // Browser storage is unavailable; the pending invoice is then only kept in memory.
  }
}
