import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncExternalStore } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NostrEvent } from "@nostrify/nostrify";
import { TooltipProvider } from "@/components/ui/tooltip";
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { PaymentRecipient } from "@/hooks/usePaymentMethod";
import type { NWCConnection } from "@/hooks/useNWC";
import { buildBoostagramNote } from "@/lib/boostagram";
import { audioDetailPath, decodeAudioDetailFallback, encodeAudioDetailFallback } from "@/lib/audioDetail";
import type { Track } from "@/lib/music";
import { parsePodcastFavorites, podcastEpisodeFavorite, podcastFavoriteTrack } from "@/hooks/usePodcasts";
import { extractStreamCandidates, isAuthorizedStreamRecipient } from "@/lib/streamRecipients";
import { buildBolt11, hexToBytes, sha256Hex } from "@/test/bolt11Fixture";

const ARTIST_SECRET = generateSecretKey();
const ARTIST = getPublicKey(ARTIST_SECRET);
const USER_SECRET = generateSecretKey();
const USER = getPublicKey(USER_SECRET);
const PROVIDER_SECRET = generateSecretKey();
const PROVIDER = getPublicKey(PROVIDER_SECRET);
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

const mocks = vi.hoisted(() => {
  const userListeners = new Set<() => void>();
  const user = {
    pubkey: "",
    subscribe: (listener: () => void) => {
      userListeners.add(listener);
      return () => { userListeners.delete(listener); };
    },
    setPubkey: (pubkey: string) => {
      user.pubkey = pubkey;
      for (const listener of [...userListeners]) listener();
    },
  };
  return {
    toast: vi.fn(),
    celebratePayment: vi.fn(),
    publishNote: vi.fn(),
    settled: undefined as { onSettled: (invoice: string) => void } | undefined,
    streamRecipient: undefined as PaymentRecipient | undefined,
    user,
    nwcConnections: [] as NWCConnection[],
    nwcSendPayment: vi.fn(),
    receiptWaiter: undefined as { promise: Promise<NostrEvent | undefined>; resolve: (event: NostrEvent | undefined) => void } | undefined,
  };
});

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => {
    const pubkey = useSyncExternalStore(mocks.user.subscribe, () => mocks.user.pubkey);
    if (!pubkey) return { user: null };
    return { user: { pubkey, signer: { signEvent: async (template: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(template, USER_SECRET) } } };
  },
}));
vi.mock("@/hooks/useNWCContext", () => ({
  useOptionalNWC: () => ({ connections: mocks.nwcConnections, sendPayment: mocks.nwcSendPayment }),
}));
vi.mock("@/hooks/useAuthor", () => ({
  useAuthor: () => ({ data: { metadata: { name: "Artist", display_name: "Artist", lud16: "artist@pay.example" } }, isLoading: false }),
}));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: { relayMetadata: { relays: [{ url: "wss://relay.example", read: true, write: true }] } } }),
}));
vi.mock("@/hooks/useToast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/useNostrPublish", () => ({ useNostrPublish: () => ({ mutateAsync: mocks.publishNote }) }));
vi.mock("@/hooks/useInvoiceSettled", () => ({
  useInvoiceSettled: (options: { onSettled: (invoice: string) => void }) => { mocks.settled = options; },
}));
vi.mock("@/hooks/useWavlake", () => ({ useWavlakeLightningAddress: () => ({ data: undefined, isLoading: false }) }));
vi.mock("@/hooks/useStreamRecipient", () => ({ useStreamRecipient: () => ({ recipient: mocks.streamRecipient, isLoading: false }) }));
vi.mock("@/lib/zapCelebration", () => ({ celebratePayment: mocks.celebratePayment }));
vi.mock("@/components/ui/qrcode", () => ({ QRCodeCanvas: () => null }));
vi.mock("@nostrify/react", () => ({
  useNostr: () => ({
    nostr: {
      relay: () => ({
        req: async function* (_filters: unknown, options?: { signal?: AbortSignal }) {
          const waiter = mocks.receiptWaiter;
          if (!waiter) return;
          const event = await waiter.promise;
          if (event && !options?.signal?.aborted) yield ["EVENT", "sub", event] as const;
        },
      }),
    },
  }),
}));

import { PlayerZapButton } from "@/components/music/PlayerZapButton";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function renderElement(element: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{element}</TooltipProvider>
    </QueryClientProvider>,
  );
}

function renderZap() {
  return renderElement(<PlayerZapButton profilePubkey={ARTIST} />);
}

const PREIMAGE = "11".repeat(32);
const PREIMAGE_HASH = bytesToHex(sha256(hexToBytes(PREIMAGE)));

function invoiceFor(amount: number, descriptionHash: string, expiry = 3600, paymentHash = sha256Hex("payment-preimage")): string {
  // 1u = 100 sats = 100,000 msat
  return buildBolt11({ hrp: `lnbc${amount / 100}u`, expiry, descriptionHash, paymentHash });
}

function deferReceipt() {
  let resolve!: (event: NostrEvent | undefined) => void;
  const promise = new Promise<NostrEvent | undefined>(res => { resolve = res; });
  mocks.receiptWaiter = { promise, resolve };
}

function podcastTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "podcast-index:episode:id:42",
    title: "Episode forty-two",
    artist: "Podcast Host",
    source: "podcast-index",
    lightningAddress: "artist@pay.example",
    url: "https://example.com/episode.mp3",
    pubkey: "",
    kind: "podcast",
    topics: ["podcast"],
    createdAt: 1,
    ...overrides,
  };
}

async function openDialog() {
  renderZap();
  fireEvent.click(await screen.findByRole("button", { name: "Zap Artist" }));
  return screen.findByRole("button", { name: /Continue with 100 sats/ });
}

beforeEach(() => {
  mocks.toast.mockClear();
  mocks.celebratePayment.mockClear();
  mocks.publishNote.mockReset();
  mocks.publishNote.mockResolvedValue({});
  mocks.settled = undefined;
  mocks.streamRecipient = undefined;
  mocks.user.pubkey = USER;
  mocks.nwcConnections = [];
  mocks.nwcSendPayment.mockReset();
  mocks.nwcSendPayment.mockResolvedValue(undefined);
  mocks.receiptWaiter?.resolve(undefined);
  mocks.receiptWaiter = undefined;
});

afterEach(() => {
  mocks.receiptWaiter?.resolve(undefined);
  mocks.receiptWaiter = undefined;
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
  it("shows the Lightning button for feed-only Lightning addresses without a Nostr identity", async () => {
    renderElement(<PlayerZapButton feedLightning={{ name: "Podcast Host", lightningAddress: "host@example.com" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    expect(await screen.findByText(/For “Podcast Host”/)).toBeInTheDocument();
    expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
  });

  it("sends a custom boostagram message as a comment when the Lightning address supports comments", async () => {
    const callbackUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        callbackUrls.push(url);
        return jsonResponse({ pr: invoiceFor(100, sha256Hex(METADATA)) });
      }),
    );
    renderElement(<PlayerZapButton feedLightning={{ name: "Podcast Host", lightningAddress: "artist@pay.example" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Great episode!" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));

    expect(await screen.findByLabelText("Lightning invoice")).toBeInTheDocument();
    expect(callbackUrls).toHaveLength(1);
    expect(new URL(callbackUrls[0]).searchParams.get("comment")).toBe("Great episode!");
    expect(new URL(callbackUrls[0]).searchParams.get("nostr")).toBeNull();
  });

  it("includes a custom boostagram message in the signed zap request", async () => {
    const callbackUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse(PAY_REQUEST);
        callbackUrls.push(url);
        return jsonResponse({ pr: invoiceFor(100, sha256Hex(METADATA)) });
      }),
    );
    renderElement(<PlayerZapButton profilePubkey={ARTIST} boost />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Artist" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Loving the show!" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));

    expect(await screen.findByLabelText("Lightning invoice")).toBeInTheDocument();
    expect(screen.getByText(/For their podcast on Ostrify/)).toBeInTheDocument();
    const nostr = new URL(callbackUrls[0]).searchParams.get("nostr");
    expect(nostr).not.toBeNull();
    expect((JSON.parse(nostr!) as { content: string }).content).toBe("Loving the show!");
  });

  it("publishes a public boostagram note only after a confirmed payment", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA), 3600, PREIMAGE_HASH);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false });
        return jsonResponse({ pr: invoice });
      }),
    );
    (window as Window & { webln?: unknown }).webln = {
      enable: vi.fn(async () => {}),
      sendPayment: vi.fn(async () => ({ preimage: PREIMAGE })),
    };
    renderElement(<PlayerZapButton track={{
      id: "podcast-index:episode:id:42",
      title: "Episode forty-two",
      artist: "Podcast Host",
      source: "podcast-index",
      lightningAddress: "artist@pay.example",
      url: "https://example.com/episode.mp3",
      pubkey: ARTIST,
      kind: "podcast",
      topics: ["podcast"],
      createdAt: 1,
      podcastGuid: "feed-1",
      episodeGuid: "episode-1",
    }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Artist" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Great show!" } });
    expect(screen.getByText(/your message, the amount, the episode or show details and a link are posted publicly on Nostr/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));

    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);
    expect(mocks.publishNote).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: /Pay with browser wallet/ }));
    await waitFor(() => expect(mocks.publishNote).toHaveBeenCalledTimes(1));
    const note = mocks.publishNote.mock.calls[0]?.[0] as { kind: number; content: string; tags: string[][] };
    const link = note.tags.find(([name]) => name === "r")?.[1];
    expect(note.kind).toBe(1);
    expect(link).toMatch(/^https:\/\/ostrify\.studio314\.us\/audio\?/);
    expect(note.content).toBe(`⚡ Just boosted 100 sats ⚡ via Ostrify\n\n> Great show!\n\n🎙️ Episode forty-two • Podcast Host\n👤 nostr:${nip19.npubEncode(ARTIST)}\n\n${link}`);
    expect(note.tags).toContainEqual(["k", "podcast:item:guid"]);
    expect(note.tags).toContainEqual(["i", "podcast:item:guid:episode-1", link]);
    expect(note.tags).toContainEqual(["k", "podcast:guid"]);
    expect(note.tags).toContainEqual(["i", "podcast:guid:feed-1"]);
    expect(note.tags).toContainEqual(["t", "boostagram"]);
    expect(note.tags).toContainEqual(["t", "value4value"]);
    expect(note.tags).toContainEqual(["amount", "100000"]);
    expect(note.tags).toContainEqual(["p", ARTIST]);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Boostagram posted" }));
  });

  it("publishes at most one public boostagram note per confirmed invoice", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        return jsonResponse({ pr: invoice, verifyUrl: "https://pay.example/verify/1" });
      }),
    );
    renderElement(<PlayerZapButton track={{
      id: "podcast-index:episode:id:43",
      title: "Episode forty-three",
      artist: "Podcast Host",
      source: "podcast-index",
      lightningAddress: "artist@pay.example",
      url: "https://example.com/episode-43.mp3",
      pubkey: "",
      kind: "podcast",
      topics: ["podcast"],
      createdAt: 1,
      podcastGuid: "feed-2",
      episodeGuid: "episode-2",
    }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Keep it up!" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);
    expect(mocks.publishNote).not.toHaveBeenCalled();

    await waitFor(() => expect(mocks.settled).toBeDefined());
    act(() => {
      mocks.settled?.onSettled(invoice);
      mocks.settled?.onSettled(invoice);
    });
    await waitFor(() => expect(mocks.publishNote).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(mocks.publishNote).toHaveBeenCalledTimes(1);
  });

  it("does not publish a public note for an empty boostagram message", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false });
        return jsonResponse({ pr: invoice, verifyUrl: "https://pay.example/verify/2" });
      }),
    );
    renderElement(<PlayerZapButton track={{
      id: "podcast-index:episode:id:44",
      title: "Episode forty-four",
      artist: "Podcast Host",
      source: "podcast-index",
      lightningAddress: "artist@pay.example",
      url: "https://example.com/episode-44.mp3",
      pubkey: "",
      kind: "podcast",
      topics: ["podcast"],
      createdAt: 1,
    }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);

    await waitFor(() => expect(mocks.settled).toBeDefined());
    act(() => mocks.settled?.onSettled(invoice));
    await waitFor(() => expect(mocks.celebratePayment).toHaveBeenCalledWith(expect.objectContaining({ key: invoice })));
    expect(mocks.publishNote).not.toHaveBeenCalled();
  });

  it("keeps a confirmed payment successful when the public boostagram post fails", async () => {
    mocks.publishNote.mockRejectedValue(new Error("relay offline"));
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        return jsonResponse({ pr: invoice, verifyUrl: "https://pay.example/verify/3" });
      }),
    );
    renderElement(<PlayerZapButton track={{
      id: "podcast-index:episode:id:45",
      title: "Episode forty-five",
      artist: "Podcast Host",
      source: "podcast-index",
      lightningAddress: "artist@pay.example",
      url: "https://example.com/episode-45.mp3",
      pubkey: "",
      kind: "podcast",
      topics: ["podcast"],
      createdAt: 1,
      podcastGuid: "feed-3",
      episodeGuid: "episode-3",
    }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Still paid" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);

    await waitFor(() => expect(mocks.settled).toBeDefined());
    act(() => mocks.settled?.onSettled(invoice));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Payment received" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Boostagram post not published",
      description: "Your payment went through, but the post failed: relay offline",
    })));
    const failureToast = mocks.toast.mock.calls.map(([value]) => value as { title?: string; variant?: string }).find(value => value?.title === "Boostagram post not published");
    expect(failureToast?.variant).not.toBe("destructive");
  });

  it("does not publish a public note for a non-boostagram zap", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        return jsonResponse({ pr: invoice, verifyUrl: "https://pay.example/verify/4" });
      }),
    );
    renderZap();
    fireEvent.click(await screen.findByRole("button", { name: "Zap Artist" }));
    expect(screen.queryByText(/posted publicly on Nostr/i)).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);

    await waitFor(() => expect(mocks.settled).toBeDefined());
    act(() => mocks.settled?.onSettled(invoice));
    await waitFor(() => expect(mocks.celebratePayment).toHaveBeenCalledWith(expect.objectContaining({ key: invoice })));
    expect(mocks.publishNote).not.toHaveBeenCalled();
  });

  it("does not publish a note when the account changes before confirmation", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        return jsonResponse({ pr: invoice, verifyUrl: "https://pay.example/verify/5" });
      }),
    );
    renderElement(<PlayerZapButton track={podcastTrack()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Switched account" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);

    await waitFor(() => expect(mocks.settled).toBeDefined());
    act(() => mocks.user.setPubkey(ARTIST));
    act(() => mocks.settled?.onSettled(invoice));
    await waitFor(() => expect(mocks.celebratePayment).toHaveBeenCalledWith(expect.objectContaining({ key: invoice })));
    expect(mocks.publishNote).not.toHaveBeenCalled();
  });

  it("does not add a comment for an empty boostagram message even when comments are allowed", async () => {
    const callbackUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        callbackUrls.push(url);
        return jsonResponse({ pr: invoiceFor(100, sha256Hex(METADATA)) });
      }),
    );
    renderElement(<PlayerZapButton track={podcastTrack()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toBeInTheDocument();
    expect(callbackUrls.length).toBeGreaterThan(0);
    expect(new URL(callbackUrls[0]).searchParams.get("comment")).toBeNull();
  });

  it("does not add a comment when the provider does not allow comments", async () => {
    const callbackUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 0 });
        callbackUrls.push(url);
        return jsonResponse({ pr: invoiceFor(100, sha256Hex(METADATA)) });
      }),
    );
    renderElement(<PlayerZapButton track={podcastTrack()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "No comments here" } });
    fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toBeInTheDocument();
    expect(callbackUrls.length).toBeGreaterThan(0);
    expect(new URL(callbackUrls[0]).searchParams.get("comment")).toBeNull();
  });

  it("publishes a public boostagram note after NWC confirms payment", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    mocks.nwcConnections = [{ connectionString: "nostr+walletconnect://test", alias: "Test Wallet", isConnected: true }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        return jsonResponse({ pr: invoice });
      }),
    );
    renderElement(<PlayerZapButton track={podcastTrack()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Via NWC" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);

    fireEvent.click(await screen.findByRole("button", { name: "Pay with Test Wallet" }));
    await waitFor(() => expect(mocks.nwcSendPayment).toHaveBeenCalledWith(expect.objectContaining({ alias: "Test Wallet" }), invoice, 100_000));
    await waitFor(() => expect(mocks.publishNote).toHaveBeenCalledTimes(1));
    const note = mocks.publishNote.mock.calls[0]?.[0] as { content: string };
    expect(note.content).toContain("Via NWC");
    expect(note.content).toContain("Just boosted 100 sats");
    expect(note.content).toContain("🎙️ Episode forty-two • Podcast Host");
  });

  it("publishes a public boostagram note after a zap receipt confirms payment", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    deferReceipt();
    const callbackUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse(PAY_REQUEST);
        callbackUrls.push(url);
        return jsonResponse({ pr: invoice });
      }),
    );
    renderElement(<PlayerZapButton track={podcastTrack({ pubkey: ARTIST, lightningAddress: undefined })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Artist" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Receipt confirmed" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);
    expect(callbackUrls.length).toBeGreaterThan(0);
    const request = JSON.parse(new URL(callbackUrls[0]).searchParams.get("nostr")!) as NostrEvent;
    const receipt = finalizeEvent({
      kind: 9735,
      content: "",
      created_at: request.created_at + 10,
      tags: [["p", ARTIST], ["bolt11", invoice], ["description", JSON.stringify(request)]],
    }, PROVIDER_SECRET);
    mocks.receiptWaiter?.resolve(receipt);
    await waitFor(() => expect(mocks.publishNote).toHaveBeenCalledTimes(1));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Zap receipt received" }));
    expect((mocks.publishNote.mock.calls[0]?.[0] as { content: string }).content).toContain("Receipt confirmed");
  });

  it("keeps an unpaid boostagram message when the dialog is closed and reopened", async () => {
    const invoice = invoiceFor(100, sha256Hex(METADATA));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse({ ...PAY_REQUEST, allowsNostr: false, commentAllowed: 200 });
        return jsonResponse({ pr: invoice });
      }),
    );
    renderElement(<PlayerZapButton track={podcastTrack()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    fireEvent.change(await screen.findByLabelText("Boostagram message"), { target: { value: "Draft message" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue with 100 sats/ }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue(invoice);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await screen.findByRole("button", { name: "Boost Podcast Host" }));
    expect(await screen.findByLabelText("Boostagram message")).toHaveValue("Draft message");
  });

  it("shows the Lightning button for a podcast episode with a feed Lightning address", async () => {
    renderElement(<PlayerZapButton track={{
      id: "podcast-index:episode:id:1",
      title: "Episode one",
      artist: "Podcast Host",
      source: "podcast-index",
      lightningAddress: "host@example.com",
      url: "https://example.com/episode.mp3",
      pubkey: "",
      kind: "podcast",
      topics: ["podcast"],
      createdAt: 1,
    }} />);
    expect(await screen.findByRole("button", { name: "Boost Podcast Host" })).toBeInTheDocument();
  });

  it("uses a tagged stream host's Lightning recipient when the event author has none", async () => {
    const hostSecret = generateSecretKey();
    const host = getPublicKey(hostSecret);
    const stream = finalizeEvent({
      kind: 30311,
      content: "",
      created_at: 1,
      tags: [["d", "glass-radio"], ["p", host, "", "host"]],
    }, generateSecretKey());
    mocks.streamRecipient = {
      pubkey: host,
      name: "Glass Radio",
      source: { lud16: "artist@pay.example" },
      params: PAY_REQUEST,
    };
    renderElement(<PlayerZapButton track={{
      id: stream.id,
      title: "Glass Radio",
      source: "tunestr",
      url: "https://example.com/live.m3u8",
      pubkey: "",
      kind: "music",
      topics: ["radio"],
      createdAt: stream.created_at,
      event: stream,
    }} />);
    expect(await screen.findByRole("button", { name: "Zap Glass Radio" })).toBeInTheDocument();
  });

  it("attaches a verified stream event only for an authorized stream host", async () => {
    const serviceSecret = generateSecretKey();
    const hostSecret = generateSecretKey();
    const host = getPublicKey(hostSecret);
    const stream = finalizeEvent({
      kind: 30311,
      content: "",
      created_at: 1,
      tags: [["d", "glass-radio"], ["p", host, "", "host"]],
    }, serviceSecret);
    mocks.streamRecipient = {
      pubkey: host,
      name: "Glass Radio",
      source: { lud16: "artist@pay.example" },
      params: PAY_REQUEST,
    };
    const callbackUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === WELL_KNOWN) return jsonResponse(PAY_REQUEST);
      callbackUrls.push(url);
      return jsonResponse({ pr: invoiceFor(100, sha256Hex(METADATA)) });
    }));
    renderElement(<PlayerZapButton track={{
      id: stream.id,
      title: "Glass Radio",
      source: "tunestr",
      url: "https://example.com/live.m3u8",
      pubkey: "",
      kind: "music",
      topics: ["radio"],
      createdAt: stream.created_at,
      event: stream,
    }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Zap Glass Radio" }));
    fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));
    await waitFor(() => expect(callbackUrls.length).toBeGreaterThan(0));
    const nostr = new URL(callbackUrls[0]).searchParams.get("nostr");
    expect(nostr).not.toBeNull();
    const request = JSON.parse(nostr!) as { tags: string[][] };
    expect(request.tags).toContainEqual(["e", stream.id]);
    expect(request.tags).toContainEqual(["a", `30311:${stream.pubkey}:glass-radio`]);
  });

  it("omits stream event tags for role-less p tags and tampered events", async () => {
    const cases: Array<{ make: () => { event: ReturnType<typeof finalizeEvent>; recipient: string } }> = [
      {
        make: () => {
          const recipient = getPublicKey(generateSecretKey());
          const event = finalizeEvent({
            kind: 30311,
            content: "",
            created_at: 1,
            tags: [["d", "show"], ["p", recipient]],
          }, generateSecretKey());
          return { event, recipient };
        },
      },
      {
        make: () => {
          const recipient = getPublicKey(generateSecretKey());
          const event = finalizeEvent({
            kind: 30311,
            content: "",
            created_at: 1,
            tags: [["d", "show"], ["p", recipient, "", "host"]],
          }, generateSecretKey());
          return { event: { ...JSON.parse(JSON.stringify(event)), id: "0".repeat(64) } as ReturnType<typeof finalizeEvent>, recipient };
        },
      },
    ];
    for (const item of cases) {
      const { event, recipient } = item.make();
      mocks.streamRecipient = {
        pubkey: recipient,
        name: "Stream",
        source: { lud16: "artist@pay.example" },
        params: PAY_REQUEST,
      };
      const callbackUrls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === WELL_KNOWN) return jsonResponse(PAY_REQUEST);
        callbackUrls.push(url);
        return jsonResponse({ pr: invoiceFor(100, sha256Hex(METADATA)) });
      }));
      const { unmount } = renderElement(<PlayerZapButton track={{
        id: event.id,
        title: "Stream",
        source: "tunestr",
        url: "https://example.com/live.m3u8",
        pubkey: "",
        kind: "music",
        topics: ["radio"],
        createdAt: event.created_at,
        event,
      }} />);
      fireEvent.click(await screen.findByRole("button", { name: "Zap Stream" }));
      fireEvent.click(await screen.findByRole("button", { name: /Continue with 100 sats/ }));
      await waitFor(() => expect(callbackUrls.length).toBeGreaterThan(0));
      const nostr = new URL(callbackUrls[0]).searchParams.get("nostr");
      expect(nostr).not.toBeNull();
      const request = JSON.parse(nostr!) as { tags: string[][] };
      expect(request.tags.some(([name]) => name === "e" || name === "k" || name === "a")).toBe(false);
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it("orders stream candidates and only trusts the author or explicit-role participants", () => {
    const authorSecret = generateSecretKey();
    const author = getPublicKey(authorSecret);
    const host = getPublicKey(generateSecretKey());
    const guest = getPublicKey(generateSecretKey());
    const other = getPublicKey(generateSecretKey());
    const stream = finalizeEvent({
      kind: 30311,
      content: "",
      created_at: 1,
      tags: [
        ["d", "show"],
        ["p", other],
        ["p", guest, "", "guest"],
        ["p", host, "", "host"],
        ["p", author, "", "host"],
      ],
    }, authorSecret);
    expect(author).toBe(stream.pubkey);
    expect(extractStreamCandidates(stream).map(candidate => candidate.pubkey)).toEqual([author, host, guest, other]);
    expect(isAuthorizedStreamRecipient(author, stream)).toBe(true);
    expect(isAuthorizedStreamRecipient(host, stream)).toBe(true);
    expect(isAuthorizedStreamRecipient(guest, stream)).toBe(true);
    expect(isAuthorizedStreamRecipient(other, stream)).toBe(false);
    const tampered = { ...JSON.parse(JSON.stringify(stream)), id: "0".repeat(64) } as typeof stream;
    expect(isAuthorizedStreamRecipient(host, tampered)).toBe(false);
  });
});

describe("buildBoostagramNote", () => {
  it("does not mention or tag the viewer on a self-boost", () => {
    const note = buildBoostagramNote({ message: "Self boost", sats: 100, recipientPubkey: ARTIST, viewerPubkey: ARTIST });
    expect(note?.content).toBe("⚡ Just boosted 100 sats ⚡ via Ostrify\n\n> Self boost");
    expect(note?.tags.some(([name]) => name === "p")).toBe(false);
  });

  it("formats a quoted boostagram with the show title, publisher, mention and link", () => {
    const note = buildBoostagramNote({
      message: "Line one\nLine two",
      sats: 121,
      title: "The Grass is Turning Green Again",
      subtitle: "Good Health",
      pubkey: ARTIST,
      url: "/podcasts/fountain/feed-1",
    });
    expect(note?.content).toBe([
      "⚡ Just boosted 121 sats ⚡ via Ostrify",
      "> Line one\n> Line two",
      `🎙️ The Grass is Turning Green Again • Good Health\n👤 nostr:${nip19.npubEncode(ARTIST)}`,
      "https://ostrify.studio314.us/podcasts/fountain/feed-1",
    ].join("\n\n"));
    expect(note?.tags).toContainEqual(["p", ARTIST]);
    expect(note?.tags).toContainEqual(["r", "https://ostrify.studio314.us/podcasts/fountain/feed-1"]);
  });

  it("omits unsafe URLs and tampered events", () => {
    const valid = finalizeEvent({ kind: 1, content: "", created_at: 1, tags: [] }, generateSecretKey());
    const tampered = { ...JSON.parse(JSON.stringify(valid)), id: "0".repeat(64) } as NostrEvent;
    const note = buildBoostagramNote({ message: "Hi", sats: 100, url: "javascript:alert(1)", event: tampered });
    expect(note?.content).toBe("⚡ Just boosted 100 sats ⚡ via Ostrify\n\n> Hi");
    expect(note?.tags.some(([name]) => name === "q" || name === "r" || name === "p")).toBe(false);
  });

  it("uses an address coordinate for addressable events without a pubkey element", () => {
    const secret = generateSecretKey();
    const pubkey = getPublicKey(secret);
    const event = finalizeEvent({ kind: 30000, content: "", created_at: 1, tags: [["d", "episode-1"]] }, secret);
    const note = buildBoostagramNote({ message: "Hi", sats: 100, event });
    expect(note?.tags).toContainEqual(["q", `30000:${pubkey}:episode-1`, ""]);
    expect(note?.tags.find(([name]) => name === "q")).toHaveLength(3);
  });
});

describe("podcast GUID persistence", () => {
  const track: Track = {
    id: "podcast-index:episode:id:42",
    title: "Episode forty-two",
    artist: "Podcast Host",
    source: "podcast-index",
    url: "https://example.com/episode.mp3",
    pubkey: "",
    kind: "podcast",
    topics: ["podcast"],
    createdAt: 1,
    podcastGuid: "feed-1",
    episodeGuid: "episode-1",
    podcastIndexEpisodeId: 42,
  };

  it("preserves GUIDs through audio detail links and fallback payloads", () => {
    const path = audioDetailPath(track);
    const params = new URLSearchParams(path.split("?")[1]);
    expect(params.get("podcastGuid")).toBe("feed-1");
    expect(params.get("episodeGuid")).toBe("episode-1");
    const packed = encodeAudioDetailFallback(track);
    expect(packed).toBeTruthy();
    const decoded = decodeAudioDetailFallback(packed ?? null);
    expect(decoded?.podcastGuid).toBe("feed-1");
    expect(decoded?.episodeGuid).toBe("episode-1");
    expect(audioDetailPath({ ...track, podcastGuid: "bad guid", episodeGuid: "bad guid" })).not.toContain("Guid");
  });

  it("round trips GUIDs through saved podcast favorites and parses legacy tags", () => {
    const favorite = podcastEpisodeFavorite(track);
    expect(favorite.feedGuid).toBe("feed-1");
    expect(favorite.episodeGuid).toBe("episode-1");
    const restored = podcastFavoriteTrack(favorite);
    expect(restored?.podcastGuid).toBe("feed-1");
    expect(restored?.episodeGuid).toBe("episode-1");
    const event: NostrEvent = {
      id: "a".repeat(64),
      pubkey: USER,
      created_at: 1,
      kind: 10054,
      content: "",
      sig: "b".repeat(128),
      tags: [
        ["ostrify-episode", favorite.id, favorite.title, favorite.publisher ?? "", "", "7", "42", "podcast-index", "https://example.com/episode.mp3", "", "", "", "1", "", "feed-1", "episode-1"],
        ["ostrify-episode", "legacy:id", "Legacy episode", "Host", "", "", "", "podcast-index", "https://example.com/legacy.mp3", "", "", ""],
      ],
    };
    const parsed = parsePodcastFavorites(event);
    const saved = parsed.find(item => item.id === favorite.id);
    expect(saved?.feedGuid).toBe("feed-1");
    expect(saved?.episodeGuid).toBe("episode-1");
    expect(parsed.find(item => item.id === "legacy:id")?.episode).toBe(true);
  });
});
