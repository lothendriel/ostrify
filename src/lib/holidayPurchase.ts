import { HOLIDAY_PRICE_USD } from '@/lib/colorThemes';
import { corsProxyUrl } from '@/lib/corsProxy';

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
}

/** Fetches a URL directly, falling back to the CORS proxy when the browser blocks the request. */
const PURCHASE_REQUEST_TIMEOUT_MS = 15_000;

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const requestInit: RequestInit = { ...init, signal: AbortSignal.timeout(PURCHASE_REQUEST_TIMEOUT_MS) };
  let response: Response;
  try {
    response = await fetch(url, requestInit);
  } catch (error) {
    // A timeout means the service is slow, not blocked; retrying through the proxy would just wait again.
    if (error instanceof DOMException && error.name === 'TimeoutError') throw new Error('The payment service took too long to respond. Try again.', { cause: error });
    response = await fetch(corsProxyUrl(url), requestInit);
  }
  if (!response.ok) throw new Error(`Request failed (${response.status}).`);
  return (await response.json()) as T;
}

/** Converts the US dollar price into sats at the current Bitcoin rate from mempool.space. */
export async function quoteHolidayThemeSats(): Promise<{ sats: number; usdPerBtc: number }> {
  const prices = await fetchJson<{ USD?: number }>(PRICE_URL);
  if (!prices.USD || prices.USD <= 0) throw new Error('The Bitcoin rate is unavailable right now. Try again shortly.');
  const sats = Math.ceil((HOLIDAY_PRICE_USD / prices.USD) * 100_000_000);
  return { sats, usdPerBtc: prices.USD };
}

/** Creates a Lightning invoice for the given number of sats through the recipient's Lightning address. */
export async function createHolidayInvoice(sats: number): Promise<{ invoice: string; verifyUrl: string }> {
  const [name, domain] = HOLIDAY_RECIPIENT_ADDRESS.split('@');
  const payRequestUrl = `https://${domain}/.well-known/lnurlp/${name}`;
  const payRequest = await fetchJson<{ callback?: string; minSendable?: number; maxSendable?: number; tag?: string }>(payRequestUrl);
  if (payRequest.tag !== 'payRequest' || !payRequest.callback) throw new Error('The payment address is unavailable right now.');

  const msats = sats * 1000;
  if (payRequest.minSendable && msats < payRequest.minSendable) throw new Error('The payment amount is below this wallet’s minimum.');
  if (payRequest.maxSendable && msats > payRequest.maxSendable) throw new Error('The payment amount is above this wallet’s maximum.');

  const callback = new URL(payRequest.callback);
  callback.searchParams.set('amount', String(msats));
  const invoiceResponse = await fetchJson<{ pr?: string; verify?: string; status?: string; reason?: string }>(callback.toString());
  if (invoiceResponse.status === 'ERROR' || !invoiceResponse.pr) throw new Error(invoiceResponse.reason ?? 'Could not create an invoice. Try again.');
  if (!invoiceResponse.verify) throw new Error('This payment address cannot confirm payments privately, so purchases are unavailable.');
  return { invoice: invoiceResponse.pr, verifyUrl: invoiceResponse.verify };
}

/** Asks the wallet whether the invoice has been paid. */
export async function isInvoiceSettled(verifyUrl: string): Promise<boolean> {
  const result = await fetchJson<{ settled?: boolean }>(verifyUrl);
  return result.settled === true;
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
