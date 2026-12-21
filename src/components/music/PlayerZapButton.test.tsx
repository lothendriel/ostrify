import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { buildBolt11, sha256Hex } from "@/test/bolt11Fixture";

const ARTIST_SECRET = generateSecretKey();
const ARTIST = getPublicKey(ARTIST_SECRET);
const USER_SECRET = generateSecretKey();
const USER = getPublicKey(USER_SECRET);
const PROVIDER = "f".repeat(64);
const METADATA = '[["text/plain","Zap Artist"]]';
const WELL_KNOWN = `https://pay.example/.well-known/lnurlp/artist`;
const CALLBACK = "https://pay.example/cb";
const PAY_REQUEST = {
  tag: "payRequest",
  callback: CALLBACK,
  minSendable: 1000,
  maxSendable: 100_000_000,
  metadata: METADATA,
  commentAllowed: 0,
  allowsNostr: true,
  nostrPubkey: PROVIDER,
};

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  celebratePayment: vi.fn(),
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { pubkey: USER, signer: { signEvent: async (template: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(template, USER_SECRET) } } }),
}));
vi.mock("@/hooks/useAuthor", () => ({
  useAuthor: () => ({ data: { metadata: { name: "Artist", display_name: "Artist", lud16: "artist@pay.example" } }, isLoading: false }),
}));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: { relayMetadata: { relays: [{ url: "wss://relay.example", read: true, write: true }] } } }),
}));
vi.mock("@/hooks/useToast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/useWavlake", () => ({ useWavlakeLightningAddress: () => ({ data: undefined, isLoading: false }) }));
vi.mock("@/lib/zapCelebration", () => ({ celebratePayment: mocks.celebratePayment }));
vi.mock("@/components/ui/qrcode", () => ({ QRCodeCanvas: () => null }));
vi.mock("@nostrify/react", () => ({
  useNostr: () => ({
    nostr: {
      relay: () => ({ req: async function* () {} }),
    },
  }),
}));

import { PlayerZapButton } from "@/components/music/PlayerZapButton";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function renderZap() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <PlayerZapButton profilePubkey={ARTIST} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function invoiceFor(amount: number, descriptionHash: string, expiry = 3600): string {
  // 1u = 100 sats = 100,000 msat
  return buildBolt11({ hrp: `lnbc${amount / 100}u`, expiry, descriptionHash, paymentHash: sha256Hex("payment-preimage") });
}

async function openDialog() {
  renderZap();
  fireEvent.click(await screen.findByRole("button", { name: "Zap Artist" }));
  return screen.findByRole("button", { name: /Continue with 100 sats/ });
}

beforeEach(() => {
  mocks.toast.mockClear();
  mocks.celebratePayment.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as Window & { webln?: unknown }).webln;
});

describe("PlayerZapButton", () => {
  it("retries as a plain payment when the service returns an invoice for a different payment", async () => {
    const zapInvoice = invoiceFor(100, sha256Hex("something else"));
    const plainInvoice = invoiceFor(100, sha256Hex(METADATA));
    const callbackUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse(PAY_REQUEST);
        callbackUrls.push(url);
        return jsonResponse({ pr: callbackUrls.length === 1 ? zapInvoice : plainInvoice });
      }),
    );

    const continueButton = await openDialog();
    fireEvent.click(continueButton);

    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(plainInvoice);
    expect(screen.getByText(/Invoice expires at/)).toBeInTheDocument();
    expect(callbackUrls).toHaveLength(2);
    expect(new URL(callbackUrls[0]).searchParams.get("nostr")).not.toBeNull();
    expect(new URL(callbackUrls[1]).searchParams.get("nostr")).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Sent as a plain Lightning payment" }));
  });

  it("replaces expired invoices with a chance to create a new one", async () => {
    // Freeze the date (but not timers) so the invoice's 1-second expiry is measured
    // from a known moment instead of racing the wall clock's next second boundary.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    const expiring = invoiceFor(100, sha256Hex(METADATA), 1);
    const fresh = invoiceFor(100, sha256Hex(METADATA), 3600);
    let callbacks = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false });
        callbacks++;
        return jsonResponse({ pr: callbacks === 1 ? expiring : fresh });
      }),
    );

    const continueButton = await openDialog();
    fireEvent.click(continueButton);
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(expiring);

    // Advance past the expiry: the pending expiry timer (still real) fires and marks it expired.
    vi.setSystemTime(new Date("2026-12-21T12:00:02Z"));
    expect(await screen.findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent(/This invoice has expired/);
    expect(screen.queryByRole("button", { name: /Open Lightning wallet/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Create a new invoice" }));
    await waitFor(() => expect(screen.getByLabelText("Lightning invoice")).toHaveValue(fresh));
    expect(screen.queryByText(/This invoice has expired/)).toBeNull();
    expect(callbacks).toBe(2);
  });

  it("marks the payment uncertain when the browser wallet never confirms", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false });
        return jsonResponse({ pr: invoice });
      }),
    );
    (window as Window & { webln?: unknown }).webln = { enable: vi.fn(async () => {}), sendPayment: vi.fn(() => new Promise(() => {})) };

    const continueButton = await openDialog();
    fireEvent.click(continueButton);
    const payButton = await screen.findByRole("button", { name: /Pay with browser wallet/ });

    vi.useFakeTimers();
    fireEvent.click(payButton);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });

    expect(screen.getByText("Payment status is unknown. Check your wallet’s history before paying again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pay with browser wallet/ })).toBeDisabled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Payment not confirmed" }));
  });

  it("aborts an in-flight invoice request when the dialog is closed, without an error toast", async () => {
    let callbackSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === WELL_KNOWN) return Promise.resolve(jsonResponse({ ...PAY_REQUEST, allowsNostr: false }));
        callbackSignal = init?.signal ?? undefined;
        return new Promise<Response>((_, reject) => {
          callbackSignal?.addEventListener("abort", () => reject(callbackSignal?.reason ?? new DOMException("Aborted", "AbortError")));
        });
      }),
    );

    const continueButton = await openDialog();
    fireEvent.click(continueButton);
    expect(await screen.findByRole("button", { name: /Creating invoice/ })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(callbackSignal?.aborted).toBe(true));
    // Let the rejected request settle; a closed dialog must not show an error.
    await act(async () => {});
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Could not create payment invoice" }));
  });
});
