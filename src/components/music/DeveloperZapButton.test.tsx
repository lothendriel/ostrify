import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { buildBolt11, sha256Hex } from "@/test/bolt11Fixture";

const USER_SECRET = generateSecretKey();
const USER = getPublicKey(USER_SECRET);
const PROVIDER = "e".repeat(64);
const DEVELOPER_PUBKEY = "0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed";
const METADATA = '[["text/plain","Support Ostrify"]]';
const WELL_KNOWN = "https://blitzwalletapp.com/.well-known/lnurlp/Gavriellecondor35-026d";
const CALLBACK = "https://blitzwalletapp.com/cb";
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
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: { relayMetadata: { relays: [{ url: "wss://relay.example", read: true, write: true }] } } }),
}));
vi.mock("@/hooks/useToast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/zapCelebration", () => ({ celebratePayment: mocks.celebratePayment }));
vi.mock("@/components/ui/qrcode", () => ({ QRCodeCanvas: () => null }));

import { DeveloperZapDialog } from "@/components/music/DeveloperZapButton";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function invoiceFor(descriptionHash: string, expiry = 3600): string {
  // 1u = 100 sats = 100,000 msat
  return buildBolt11({ hrp: "lnbc1u", expiry, descriptionHash, paymentHash: sha256Hex("payment-preimage") });
}

function renderDialog() {
  const onOpenChange = vi.fn();
  render(<DeveloperZapDialog open onOpenChange={onOpenChange} />);
  return { onOpenChange };
}

beforeEach(() => {
  mocks.toast.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DeveloperZapDialog", () => {
  it("falls back to a plain payment when the zap request is ignored", async () => {
    const zapInvoice = invoiceFor(sha256Hex("something else"));
    const plainInvoice = invoiceFor(sha256Hex(METADATA));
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

    renderDialog();
    fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));

    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(plainInvoice);
    expect(callbackUrls).toHaveLength(2);
    const first = new URL(callbackUrls[0]).searchParams;
    expect(first.get("nostr")).not.toBeNull();
    expect(JSON.parse(first.get("nostr")!).tags).toContainEqual(["p", DEVELOPER_PUBKEY]);
    expect(first.get("lnurl")).not.toBeNull();
    expect(new URL(callbackUrls[1]).searchParams.get("nostr")).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Sent as a plain Lightning payment" }));
    expect(screen.getByText(/Invoice expires at/)).toBeInTheDocument();
  });

  it("replaces an expired invoice with a new one", async () => {
    // Freeze the date (but not timers) so the invoice's 1-second expiry is measured
    // from a known moment instead of racing the wall clock's next second boundary.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    const expiring = invoiceFor(sha256Hex(METADATA), 1);
    const fresh = invoiceFor(sha256Hex(METADATA), 3600);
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

    renderDialog();
    fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(expiring);

    // Advance past the expiry: the pending expiry timer (still real) fires and marks it expired.
    vi.setSystemTime(new Date("2026-12-21T12:00:02Z"));
    expect(await screen.findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent(/This invoice has expired/);
    expect(screen.queryByRole("button", { name: /Open Lightning wallet/ })).toBeNull();
    expect(callbacks).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Create a new invoice" }));
    await waitFor(() => expect(screen.getByLabelText("Lightning invoice")).toHaveValue(fresh));
    expect(screen.queryByText(/This invoice has expired/)).toBeNull();
    expect(callbacks).toBe(2);
  });
});
