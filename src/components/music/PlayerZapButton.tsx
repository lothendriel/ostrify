import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNostr } from "@nostrify/react";
import type { NostrEvent } from "@nostrify/nostrify";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Coins, Copy, ExternalLink, Wallet, Zap } from "lucide-react";
import { nip19, verifyEvent } from "nostr-tools";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { useToast } from "@/hooks/useToast";
import { useInvoiceSettled } from "@/hooks/useInvoiceSettled";
import { useInvoiceExpired } from "@/hooks/useInvoiceExpired";
import { usePaymentMethod } from "@/hooks/usePaymentMethod";
import { useStreamRecipient } from "@/hooks/useStreamRecipient";
import { isAuthorizedStreamRecipient, isStreamEvent } from "@/lib/streamRecipients";
import { useOptionalNWC } from "@/hooks/useNWCContext";
import { useOptionalListeningSats } from "@/hooks/useListeningSatsContext";
import { NWCPaymentError, type NWCConnection } from "@/hooks/useNWC";
import { ListeningSatsPanel } from "@/components/music/ListeningSatsPanel";
import { useNostrPublish } from "@/hooks/useNostrPublish";
import { assertInvoiceAmount, invoiceExpiresAt, verifyPaymentPreimage } from "@/lib/bolt11";
import { buildBoostagramNote, type BoostagramContext } from "@/lib/boostagram";
import {
  getBrowserWallet,
  withTimeout,
  WALLET_ENABLE_TIMEOUT_MS,
  WALLET_PAYMENT_TIMEOUT_MS,
  ZAP_SIGN_TIMEOUT_MS,
  type WalletStatus,
} from "@/lib/browserWallet";
import { requestLnurlInvoice } from "@/lib/lnurlInvoice";
import { lnurlToUrl, resolveLnurlPay, type LnurlPayParams, type LnurlSource } from "@/lib/lnurlPay";
import type { Track } from "@/lib/music";
import { useWavlakeLightningAddress } from "@/hooks/useWavlake";
import { cn } from "@/lib/utils";
import { celebratePayment } from "@/lib/zapCelebration";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { QRCodeCanvas } from "@/components/ui/qrcode";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const HEX_KEY = /^[0-9a-f]{64}$/i;
const DOUBLE_PAY_WARNING = "Check your wallet’s history before trying again to avoid paying twice.";

/** Describe a failed payment: the wallet's own message, plus a warning when the outcome is unknown. */
function paymentFailureDescription(error: unknown, uncertain: boolean, fallback: string): string {
  const detail = error instanceof Error ? error.message.trim() : "";
  if (!uncertain) return detail || fallback;
  if (/check your wallet/i.test(detail)) return detail;
  return detail ? `${detail} ${DOUBLE_PAY_WARNING}` : DOUBLE_PAY_WARNING;
}
const AMOUNTS = [21, 100, 500, 1000];
const MAX_BOOST_MESSAGE_LENGTH = 500;
const ARTIST_ZAP_MESSAGE = "I was listening to your audio on Ostrify. Love it!";
const PROFILE_TIP_MESSAGE = "Thanks for the music! Tipped from your Ostrify profile.";

type Recipient = { pubkey: string; name: string; role: "Artist" | "Publisher" | "Member" | "Host"; source: LnurlSource; params: LnurlPayParams };
type ReceiptWatch = { invoice: string; provider: string; recipient: string; requestId: string; relays: string[]; since: number };
type BoostNoteDraft = { invoice: string; message: string; sats: number; recipientPubkey?: string; track?: Track | null; context?: BoostagramContext; userPubkey: string };

/** Only the recipient's advertised provider can report this exact invoice/request. */
function matchesReceipt(event: NostrEvent, watch: ReceiptWatch): boolean {
  if (event.kind !== 9735 || event.pubkey !== watch.provider || !verifyEvent(event)) return false;
  const tag = (name: string) => event.tags.find(([key]) => key === name)?.[1];
  if (tag("p") !== watch.recipient || tag("bolt11")?.toLowerCase() !== watch.invoice.toLowerCase()) return false;
  try {
    const description = tag("description");
    if (!description) return false;
    const request: NostrEvent = JSON.parse(description);
    return request.kind === 9734 && request.id === watch.requestId && verifyEvent(request);
  } catch {
    return false;
  }
}

/** A Wavlake artist page: the same payment rules as a Wavlake track, without a track. */
export interface WavlakeArtistTip {
  artistId: string;
  name: string;
  /** The artist's `artistNpub` from Wavlake, when published. */
  nostrPubkey?: string;
}

export function PlayerZapButton({ track, className, iconClassName, video = false, chatEvent, chatRelays = [], profilePubkey, wavlakeArtist, feedLightning, zapEvent, tipMessage, boost = false, boostagram, showLabel = false, streamingSats = false, onProfilePaymentAvailable, open: controlledOpen, onOpenChange, onAvailabilityChange }: { track?: Track | null; className?: string; iconClassName?: string; video?: boolean; chatEvent?: NostrEvent; chatRelays?: string[]; /** Tip an artist or publisher directly from their profile page. */ profilePubkey?: string; /** Tip a Wavlake artist from their Wavlake page. */ wavlakeArtist?: WavlakeArtistTip; /** Tip a Podcasting 2.0 show host from its feed value block (no Nostr identity). */ feedLightning?: { name: string; lightningAddress: string }; /** A Nostr event (e.g. a playlist) the zap should reference with e/a tags. */ zapEvent?: NostrEvent; /** Custom tip message; defaults to the profile tip message. */ tipMessage?: string; /** Open as a Podcasting 2.0 boostagram with a custom message. Podcast tracks and feed Lightning recipients enable this automatically. */ boost?: boolean; /** Podcast episode/show references for the public boostagram note when there is no track. */ boostagram?: BoostagramContext; /** Show a text label beside the icon. */ showLabel?: boolean; /** Offer streaming sats for the currently playing track inside this dialog. */ streamingSats?: boolean; /** Reports whether a profile can receive payments, once its lookup has finished. */ onProfilePaymentAvailable?: (available: boolean, settled: boolean) => void; /** Controlled payment dialog state; omit to let the trigger manage it. */ open?: boolean; onOpenChange?: (open: boolean) => void; /** Reports whether a zap control is currently available for this recipient set. */ onAvailabilityChange?: (available: boolean) => void }) {
  const fixedMessage = chatEvent ? "Thanks for your message on Ostrify!" : video ? "I was watching your video on Ostrify. Love it!" : tipMessage ?? (profilePubkey || wavlakeArtist ? PROFILE_TIP_MESSAGE : ARTIST_ZAP_MESSAGE);
  const isBoostagram = boost || !!feedLightning || track?.kind === "podcast";
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const openRefs = useRef({ controlledOpen, onOpenChange });
  useLayoutEffect(() => { openRefs.current = { controlledOpen, onOpenChange }; });
  const setOpen = useCallback((next: boolean) => {
    if (openRefs.current.controlledOpen === undefined) setInternalOpen(next);
    openRefs.current.onOpenChange?.(next);
  }, []);
  const [amount, setAmount] = useState("100");
  const [tipMode, setTipMode] = useState<"once" | "stream">("once");
  const [boostMessage, setBoostMessage] = useState("");
  const message = isBoostagram ? boostMessage.trim() : fixedMessage;
  const [invoice, setInvoice] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [noteSent, setNoteSent] = useState(false);
  const [receiptWatch, setReceiptWatch] = useState<ReceiptWatch | null>(null);
  const [verifyUrl, setVerifyUrl] = useState<string | null>(null);
  const [lockedRecipient, setLockedRecipient] = useState<Recipient | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [retryNote, setRetryNote] = useState<string | null>(null);
  const [isPaying, setIsPaying] = useState(false);
  const [paymentUncertain, setPaymentUncertain] = useState(false);
  const [walletStatus, setWalletStatus] = useState<WalletStatus>(() => getBrowserWallet().status);
  const [copied, setCopied] = useState(false);
  const dialogSession = useRef(0);
  const invoiceAbort = useRef<AbortController | null>(null);
  const paymentPending = useRef(false);
  // The amount each invoice was created for, so a confirmed payment can be celebrated with it.
  const invoiceSats = useRef<{ invoice: string; sats: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const { config } = useAppContext();
  const { toast } = useToast();
  const { mutateAsync: publishNote } = useNostrPublish();
  const publishNoteRef = useRef(publishNote);
  const currentUserRef = useRef(user);
  useLayoutEffect(() => { publishNoteRef.current = publishNote; currentUserRef.current = user; });
  const nwc = useOptionalNWC();
  const listening = useOptionalListeningSats();
  const nwcConnections = nwc?.connections ?? [];
  const boostNoteDraft = useRef<BoostNoteDraft | null>(null);
  const streamingRunning = streamingSats && !!listening && listening.status !== "idle";
  const showingStream = streamingSats && !!listening && (streamingRunning || tipMode === "stream");

  /** Celebrate a confirmed payment for this invoice. The shared celebration ignores repeats. */
  const confirmPayment = useCallback((invoice: string) => {
    if (invoiceSats.current?.invoice !== invoice) return;
    celebratePayment({ key: invoice, sats: invoiceSats.current.sats, origin: triggerRef.current?.getBoundingClientRect() });

    const draft = boostNoteDraft.current;
    if (!draft || draft.invoice !== invoice) return;
    boostNoteDraft.current = null;
    if (currentUserRef.current?.pubkey !== draft.userPubkey) return;
    const note = buildBoostagramNote({
      message: draft.message,
      sats: draft.sats,
      recipientPubkey: draft.recipientPubkey,
      viewerPubkey: draft.userPubkey,
      pubkey: draft.context?.pubkey,
      title: draft.context?.title,
      subtitle: draft.context?.subtitle,
      podcastGuid: draft.context?.podcastGuid,
      episodeGuid: draft.context?.episodeGuid,
      url: draft.context?.url,
      event: draft.context?.event,
      track: draft.track,
    });
    if (!note) return;
    void publishNoteRef.current({ kind: 1, content: note.content, tags: note.tags }).then(() => {
      toast({ title: "Boostagram posted", description: "Your message was published to Nostr." });
    }).catch((error: unknown) => {
      toast({
        title: "Boostagram post not published",
        description: error instanceof Error ? `Your payment went through, but the post failed: ${error.message}` : "Your payment went through, but the public post was not published.",
      });
    });
  }, [toast]);

  // Wavlake tracks: Wavlake's Nostr key can belong to an unrelated account, so pay the artist's
  // Wavlake wallet and never the Nostr key. Other tracks keep the Nostr artist/publisher lookup.
  // A Wavlake artist page passes the same three values a Wavlake track would supply.
  const wavlakeArtistId = wavlakeArtist ? wavlakeArtist.artistId : track?.source === "wavlake" && !chatEvent ? track.artistId : undefined;
  const wavlakeAddress = useWavlakeLightningAddress(wavlakeArtistId, !!wavlakeArtistId);
  const wavlakeArtistName = wavlakeArtist ? wavlakeArtist.name : track?.artist;
  const wavlakeRecipient: Recipient | undefined = wavlakeAddress.data?.lightningAddress ? {
    pubkey: "",
    name: wavlakeArtistName || "Wavlake artist",
    role: "Artist",
    source: { lud16: wavlakeAddress.data.lightningAddress },
    params: { callback: "", minSendable: 0, maxSendable: 0, metadata: "", commentAllowed: 0, allowsNostr: false },
  } : undefined;
  const wavlakeTrack = !!wavlakeArtistId;
  // Tracks and artist pages both use the artist record's declared Nostr key, so the player matches the artist page.
  // The Wavlake wallet is still tried first.
  const wavlakeKeySource = wavlakeArtist ? wavlakeArtist.nostrPubkey : wavlakeAddress.data?.nostrPubkey;
  const wavlakeNostrCandidate = wavlakeTrack && wavlakeKeySource && HEX_KEY.test(wavlakeKeySource) ? wavlakeKeySource.toLowerCase() : undefined;
  const profileKey = profilePubkey && HEX_KEY.test(profilePubkey) ? profilePubkey.toLowerCase() : undefined;
  // The artist record's `artistNpub` is used directly, on the artist page and in the player alike.
  const artistKey = profileKey ?? (wavlakeTrack
    ? wavlakeNostrCandidate
    : track?.artistPubkey && HEX_KEY.test(track.artistPubkey) ? track.artistPubkey.toLowerCase() : undefined);
  // A profile page is one identity, so there is no separate publisher to fall back to.
  const publisherPubkey = profileKey ? undefined : chatEvent?.pubkey ?? (wavlakeTrack ? undefined : track?.pubkey);
  const publisherKey = publisherPubkey && HEX_KEY.test(publisherPubkey) ? publisherPubkey.toLowerCase() : undefined;
  const artist = usePaymentMethod(artistKey);
  const publisher = usePaymentMethod(publisherKey && publisherKey !== artistKey ? publisherKey : undefined);
  // Wait for an explicit artist's lookup to finish before choosing the publisher.
  const artistPending = !!artistKey && (artist.author.isLoading || (artist.query.isFetching && !artist.query.data));
  const chosen = artist.query.data ? { key: artistKey!, role: "Artist" as const, ...artist } : !artistPending && publisher.query.data ? { key: publisherKey!, role: chatEvent ? "Member" as const : track?.source === "wavlake" ? "Artist" as const : "Publisher" as const, ...publisher } : undefined;
  const method = chosen?.query.data;
  const metadata = chosen?.author.data?.metadata;
  const availableRecipient: Recipient | undefined = chosen && method ? {
    pubkey: chosen.key,
    name: metadata?.display_name || metadata?.name || nip19.npubEncode(chosen.key),
    role: chosen.role,
    ...method,
  } : undefined;
  // Streams may be published by a service account while a tagged participant (host) owns the Lightning address.
  const streamRecipientData = useStreamRecipient(track?.event).recipient;
  const streamRecipient: Recipient | undefined = streamRecipientData && HEX_KEY.test(streamRecipientData.pubkey) ? {
    pubkey: streamRecipientData.pubkey.toLowerCase(),
    name: streamRecipientData.name,
    role: "Host",
    source: streamRecipientData.source,
    params: streamRecipientData.params,
  } : undefined;
  // Feed value blocks give a Lightning address with no Nostr identity; use it only when no Nostr recipient was found.
  const feedAddress = feedLightning?.lightningAddress ?? track?.lightningAddress;
  const feedName = feedLightning ? feedLightning.name : track?.artist;
  const feedRecipient: Recipient | undefined = !availableRecipient && !streamRecipient && feedAddress ? {
    pubkey: "",
    name: feedName || "Podcast host",
    role: "Publisher",
    source: { lud16: feedAddress },
    params: { callback: "", minSendable: 0, maxSendable: 0, metadata: "", commentAllowed: 0, allowsNostr: false },
  } : undefined;
  const recipient = lockedRecipient ?? wavlakeRecipient ?? availableRecipient ?? streamRecipient ?? feedRecipient;
  const hasBrowserWallet = walletStatus === "available" || walletStatus === "sidecar";
  const expired = useInvoiceExpired(expiresAt);

  useEffect(() => {
    if (!open) return;
    const refresh = () => setWalletStatus(getBrowserWallet().status);
    window.addEventListener("webln:ready", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    // Also catch providers that do not announce readiness or are replaced later.
    const interval = window.setInterval(refresh, 2000);
    refresh();
    return () => {
      window.removeEventListener("webln:ready", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(interval);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !receiptWatch || receiptWatch.relays.length === 0) return;
    const controller = new AbortController();
    let received = false;
    const watchRelay = async (url: string) => {
      try {
        const filter = { kinds: [9735], authors: [receiptWatch.provider], '#p': [receiptWatch.recipient], since: receiptWatch.since, limit: 100 };
        for await (const message of nostr.relay(url).req([filter], { signal: controller.signal })) {
          if (message[0] !== 'EVENT' || received || controller.signal.aborted || !matchesReceipt(message[2], receiptWatch)) continue;
          received = true;
          controller.abort();
          dialogSession.current++;
          setOpen(false);
          setInvoice(null);
          setExpiresAt(null);
          setReceiptWatch(null);
          setCopied(false);
          setPaymentUncertain(false);
          setLockedRecipient(null);
          setBoostMessage("");
          toast({ title: "Zap receipt received", description: "The recipient’s Lightning provider reported your zap." });
          // The artist's engagement is cached, so a zap made here would not show on their stats until it expired.
          void queryClient.invalidateQueries({ queryKey: ["artist-engagement"] });
          confirmPayment(receiptWatch.invoice);
          break;
        }
      } catch {
        // Other relays can still deliver a receipt; the user can always close manually.
      }
    };
    for (const url of receiptWatch.relays) void watchRelay(url);
    return () => controller.abort();
  }, [nostr, open, receiptWatch, toast, confirmPayment, queryClient, setOpen]);

  // Some Lightning services (LUD-21) publish a verify URL that reports whether an invoice has been paid.
  // This confirms payments made from any wallet, not only the browser wallet or Nostr zap receipts.
  useInvoiceSettled({
    invoice: open ? invoice : null,
    verifyUrl,
    onSettled: (paidInvoice) => {
      dialogSession.current++;
      setOpen(false);
      setInvoice(null);
      setExpiresAt(null);
      setReceiptWatch(null);
      setVerifyUrl(null);
      setCopied(false);
      setPaymentUncertain(false);
      setLockedRecipient(null);
      setBoostMessage("");
      toast({ title: "Payment received", description: "The Lightning service confirmed your payment." });
      confirmPayment(paidInvoice);
    },
  });

  const close = (nextOpen: boolean) => {
    if (!nextOpen && paymentPending.current) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      dialogSession.current++;
      invoiceAbort.current?.abort();
      invoiceAbort.current = null;
      setInvoice(null);
      setExpiresAt(null);
      setVerifyUrl(null);
      setNoteSent(false);
      setReceiptWatch(null);
      setCopied(false);
      setPaymentUncertain(false);
      setLockedRecipient(null);
      boostNoteDraft.current = null;
      setIsCreating(false);
      setRetryNote(null);
      setTipMode("once");
    }
  };

  const createInvoice = async () => {
    if (!recipient) return;
    const sats = Number(amount);
    if (!Number.isSafeInteger(sats) || sats <= 0 || sats > Number.MAX_SAFE_INTEGER / 1000) {
      toast({ title: "Enter a valid amount", description: "Choose a positive whole number of sats.", variant: "destructive" });
      return;
    }
    if (isBoostagram && boostMessage.length > MAX_BOOST_MESSAGE_LENGTH) {
      toast({ title: "Boostagram message is too long", description: `Keep it to ${MAX_BOOST_MESSAGE_LENGTH} characters or fewer.`, variant: "destructive" });
      return;
    }
    const session = dialogSession.current;
    // A new invoice supersedes any previous request, including one still in flight.
    invoiceAbort.current?.abort();
    const controller = new AbortController();
    invoiceAbort.current = controller;
    setIsCreating(true);
    setRetryNote(null);
    const onRetry = ({ attempt, attempts, reason }: { attempt: number; attempts: number; reason: string }) => {
      if (session === dialogSession.current) setRetryNote(`Lightning service ${reason}. Retrying (attempt ${attempt + 1} of ${attempts})…`);
    };
    const shouldContinue = () => session === dialogSession.current && !controller.signal.aborted;
    try {
      // Refresh the recipient's payment endpoint before requesting an invoice.
      const params = await resolveLnurlPay(recipient.source, controller.signal, { onRetry, shouldContinue });
      const amountMsat = sats * 1000;
      if (amountMsat < params.minSendable || amountMsat > params.maxSendable) {
        throw new Error(`This payment method accepts ${Math.ceil(params.minSendable / 1000)}–${Math.floor(params.maxSendable / 1000)} sats.`);
      }
      // Nostr zap requests need a recipient identity; feed-only Lightning addresses have none.
      const nostrPubkey = params.nostrPubkey;
      const canAttachZap = !!(user && params.allowsNostr && nostrPubkey && HEX_KEY.test(nostrPubkey) && HEX_KEY.test(recipient.pubkey));
      // Builds one invoice request. `withZap` attaches the signed NIP-57 zap request when the recipient supports it.
      const requestInvoice = async (withZap: boolean, allowOpaqueCommitment = false) => {
        const query: Record<string, string> = {};
        // An invoice may commit to the zap request or, if the service ignored it, to LUD-06 metadata.
        const commitments = [params.metadata];
        let watch: Omit<ReceiptWatch, "invoice"> | undefined;
        let attachedNote = false;
        if (withZap && canAttachZap && user && nostrPubkey) {
          const lnurlUrl = lnurlToUrl(recipient.source);
          const { bech32 } = await import("@scure/base");
          const lnurl = lnurlUrl ? bech32.encode("lnurl", bech32.toWords(new TextEncoder().encode(lnurlUrl)), false) : undefined;
          const relays = chatEvent
            ? chatRelays
            : [...new Set(config.relayMetadata.relays.filter((relay) => relay.read || relay.write).map((relay) => relay.url))];
          const tags = [
            ["relays", ...relays],
            ["amount", String(amountMsat)],
            ["p", recipient.pubkey],
            ...(lnurl ? [["lnurl", lnurl]] : []),
          ];
          // Event zaps reference the signed message, stream, or track as well as its author. Audio tracks
          // need this too: without the `e` tag the receipt counts as a profile tip, and the artist's
          // dashboard shows the track with no zaps. The author check below keeps it to the artist's own event.
          const event = chatEvent ?? zapEvent ?? track?.event;
          if (event && verifyEvent(event) && (event.pubkey === recipient.pubkey || (isStreamEvent(event) && isAuthorizedStreamRecipient(recipient.pubkey, event)))) {
            tags.push(["e", event.id], ["k", String(event.kind)]);
            const identifier = event.tags.find(([name]) => name === "d")?.[1];
            if (event.kind >= 30000 && event.kind < 40000 && identifier) tags.push(["a", `${event.kind}:${event.pubkey}:${identifier}`]);
          }
          const request = await withTimeout(
            user.signer.signEvent({ kind: 9734, content: message, created_at: Math.floor(Date.now() / 1000), tags }),
            ZAP_SIGN_TIMEOUT_MS,
            "The remote signer did not respond in time.",
          );
          attachedNote = true;
          const requestJson = JSON.stringify(request);
          commitments.unshift(requestJson);
          watch = { provider: nostrPubkey.toLowerCase(), recipient: recipient.pubkey, requestId: request.id, relays, since: Math.max(0, request.created_at - 60) };
          query.nostr = requestJson;
          if (lnurl) query.lnurl = lnurl;
        } else if (message && params.commentAllowed >= message.length) {
          // LUD-12 comments are supported only when advertised by the recipient.
          query.comment = message;
          attachedNote = true;
        }
        // Transient failures (network errors, timeouts, 429, 5xx) are retried with backoff. The signed
        // zap request is reused unchanged so receipt matching still works; nothing is paid until the
        // user pays an invoice, so an extra unused invoice from a retry is harmless.
        const result = await requestLnurlInvoice({
          callback: params.callback,
          amountMsat,
          params: query,
          commitments,
          allowOpaqueCommitment,
          fetchOptions: { signal: controller.signal, onRetry, shouldContinue },
        });
        return { ...result, watch, attachedNote };
      };

      let result: Awaited<ReturnType<typeof requestInvoice>>;
      let plainFallback = false;
      if (!canAttachZap) {
        // An opaque description hash from the service is accepted here; the approved amount is still checked.
        result = await requestInvoice(false, true);
      } else {
        try {
          result = await requestInvoice(true);
        } catch (error) {
          // Some services can't attach a zap request (or return an invoice for something else), and a
          // remote signer may not answer. Retry as a plain Lightning payment, which must still charge
          // the approved amount. Only closing or replacing this dialog cancels the request.
          if (controller.signal.aborted) throw error;
          result = await requestInvoice(false, true);
          plainFallback = true;
        }
      }
      if (session === dialogSession.current) {
        setInvoice(result.pr);
        invoiceSats.current = { invoice: result.pr, sats };
        const noteUser = currentUserRef.current;
        boostNoteDraft.current = isBoostagram && message && noteUser ? {
          invoice: result.pr,
          message,
          sats,
          recipientPubkey: recipient.pubkey || undefined,
          track,
          context: boostagram,
          userPubkey: noteUser.pubkey,
        } : null;
        setExpiresAt(invoiceExpiresAt(result.decoded));
        setVerifyUrl(result.verifyUrl ?? null);
        setNoteSent(result.attachedNote);
        setReceiptWatch(result.watch ? { ...result.watch, invoice: result.pr } : null);
        setPaymentUncertain(false);
        if (plainFallback) toast({ title: "Sent as a plain Lightning payment", description: "This service could not attach your Nostr zap request, so the payment won’t show as a Nostr zap." });
      }
    } catch (error) {
      // A request cancelled because the dialog closed (or a newer invoice replaced it) needs no toast.
      if (session === dialogSession.current) {
        toast({ title: "Could not create payment invoice", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
      }
    } finally {
      if (invoiceAbort.current === controller) invoiceAbort.current = null;
      if (session === dialogSession.current) {
        setIsCreating(false);
        setRetryNote(null);
      }
    }
  };

  const payWithBrowserWallet = async () => {
    if (!invoice || paymentPending.current) return;
    const { wallet: browserWallet, status } = getBrowserWallet();
    setWalletStatus(status);
    if (!browserWallet) {
      toast({ title: "Browser wallet not found", description: "Unlock your wallet extension and refresh or recheck wallet detection.", variant: "destructive" });
      return;
    }
    const session = dialogSession.current;
    let walletRequested = false;
    let paymentRequested = false;
    paymentPending.current = true;
    setIsPaying(true);
    try {
      // Check again immediately before handing an untrusted invoice to a wallet.
      const decoded = assertInvoiceAmount(invoice, Number(amount) * 1000);
      if (!decoded.paymentHash || !/^[0-9a-f]{64}$/i.test(decoded.paymentHash)) throw new Error("This invoice has no valid payment hash.");
      walletRequested = true;
      await withTimeout(browserWallet.enable(), WALLET_ENABLE_TIMEOUT_MS, "Your Lightning wallet did not respond.");
      if (session !== dialogSession.current) return;
      paymentRequested = true;
      const result = await withTimeout(browserWallet.sendPayment(invoice), WALLET_PAYMENT_TIMEOUT_MS, "Your Lightning wallet did not confirm in time.");
      // The wallet has already paid by now, so report success even if the dialog moved on.
      if (!result || !verifyPaymentPreimage(result.preimage, decoded.paymentHash)) {
        throw new Error("The wallet did not return a valid payment confirmation.");
      }
      paymentPending.current = false;
      confirmPayment(invoice);
      setBoostMessage("");
      if (session === dialogSession.current) close(false);
      toast({ title: "Payment sent", description: "Your Lightning wallet confirmed the payment." });
    } catch (error) {
      // A request that was never sent to the wallet can be dropped silently after the dialog has moved on.
      if (session !== dialogSession.current && !paymentRequested) return;
      if (paymentRequested && session === dialogSession.current) setPaymentUncertain(true);
      toast({
        title: paymentRequested ? "Payment not confirmed" : walletRequested ? "Could not connect to your Lightning wallet" : "This invoice cannot be paid",
        description: paymentFailureDescription(error, paymentRequested, "You can still pay the invoice manually."),
        variant: "destructive",
      });
    } finally {
      paymentPending.current = false;
      setIsPaying(false);
    }
  };

  const payWithNwc = async (connection: NWCConnection) => {
    if (!invoice || paymentPending.current || !nwc) return;
    const session = dialogSession.current;
    paymentPending.current = true;
    setIsPaying(true);
    try {
      // Check again immediately before handing an untrusted invoice to a wallet.
      const decoded = assertInvoiceAmount(invoice, Number(amount) * 1000);
      if (!decoded.paymentHash || !/^[0-9a-f]{64}$/i.test(decoded.paymentHash)) throw new Error("This invoice has no valid payment hash.");
      await nwc.sendPayment(connection, invoice, Number(amount) * 1000);
      paymentPending.current = false;
      confirmPayment(invoice);
      setBoostMessage("");
      if (session === dialogSession.current) close(false);
      toast({ title: "Payment sent", description: `${connection.alias} confirmed the payment.` });
    } catch (error) {
      // The wallet reports whether the payment request was sent, so a rejected invoice or an
      // unreadable connection string is not mistaken for a payment that may have gone through.
      const sent = error instanceof NWCPaymentError && error.requestSent;
      const uncertain = error instanceof NWCPaymentError && error.uncertain;
      if (session !== dialogSession.current && !sent) return;
      if (uncertain && session === dialogSession.current) setPaymentUncertain(true);
      toast({
        title: uncertain ? "Payment not confirmed" : sent ? "Payment failed" : "This invoice cannot be paid",
        description: paymentFailureDescription(error, uncertain, "Please try again."),
        variant: "destructive",
      });
    } finally {
      paymentPending.current = false;
      setIsPaying(false);
    }
  };

  const copyInvoice = async () => {
    if (!invoice) return;
    try {
      await navigator.clipboard.writeText(invoice);
      setCopied(true);
      toast({ title: "Invoice copied", description: "Paste it into your Lightning wallet to pay." });
    } catch {
      toast({ title: "Could not copy invoice", description: "Select and copy the invoice text instead.", variant: "destructive" });
    }
  };

  // Let a profile page explain when there's no way to pay, instead of silently hiding the control.
  const profileLookupDone = !!profileKey && !artist.query.isLoading && !publisher.query.isLoading && !wavlakeAddress.isLoading;
  useEffect(() => {
    if (profilePubkey) onProfilePaymentAvailable?.(!!recipient, profileLookupDone);
  }, [profilePubkey, recipient, profileLookupDone, onProfilePaymentAvailable]);
  // Never offer to tip yourself from your own profile page.
  const available = !!recipient
    && !!(track || chatEvent || profileKey || wavlakeArtist || feedLightning || zapEvent)
    && !(chatEvent && chatEvent.pubkey === user?.pubkey)
    && !(profileKey && profileKey === user?.pubkey)
    && !(zapEvent && zapEvent.pubkey === user?.pubkey && !profileKey);
  useEffect(() => {
    onAvailabilityChange?.(available);
  }, [available, onAvailabilityChange]);
  if (!available && !streamingRunning) return null;
  if (!recipient && !streamingRunning) return null;
  // A dialog opened from an external menu still needs a recipient locked in for the payment.
  if (open && !lockedRecipient && recipient) setLockedRecipient(recipient);
  const paramsKnown = !!recipient?.params.callback;
  const canAttachZap = !!(user && recipient && recipient.params.allowsNostr && recipient.params.nostrPubkey && HEX_KEY.test(recipient.params.nostrPubkey) && HEX_KEY.test(recipient.pubkey));
  const canAttachComment = paramsKnown && !!recipient && recipient.params.commentAllowed > 0 && recipient.params.commentAllowed >= message.length;
  const attachmentHint = canAttachZap
    ? "Included in your public Nostr zap request."
    : canAttachComment
      ? "Sent to the recipient’s Lightning provider as a payment comment."
      : paramsKnown
        ? "This provider does not advertise support for the full message; the payment can still be made without it."
        : "Your message is attached to the payment when the recipient’s Lightning provider supports it.";
  const publicPostHint = isBoostagram && !!message
    ? user
      ? " After payment is confirmed, your message, the amount, the episode or show details and a link are posted publicly on Nostr."
      : " Log in before continuing to also post your message, the amount, the episode or show details and a link publicly on Nostr after payment."
    : "";
  const messageHint = !message
    ? isBoostagram ? "Add a message for the host to send a boostagram." : attachmentHint
    : `${attachmentHint}${publicPostHint}`;
  const actionLabel = isBoostagram ? "Boost" : "Zap";
  const recipientName = recipient?.name ?? listening?.currentTrack?.artist ?? "this creator";
  const recipientRole = recipient?.role ?? "creator";
  const streamingStatusLabel = listening?.status === "active"
    ? (listening.paying ? "paying" : "active")
    : listening?.status === "error"
      ? "paused"
      : listening?.pauseReason === "playback"
        ? "playback paused"
        : listening?.pauseReason === "unsupported"
          ? "waiting for a supported track"
          : listening?.pauseReason === "resolving"
            ? "checking the Lightning address"
            : listening?.status === "paused"
              ? "paused"
              : "starting";
  const triggerLabel = streamingRunning
    ? `Streaming sats: ${listening?.session?.amountSats ?? 0} sats per minute, ${streamingStatusLabel}. Open streaming sats.`
    : `${actionLabel} ${recipientName}`;
  const openDialog = () => {
    if (streamingRunning) {
      setTipMode("stream");
      setOpen(true);
      return;
    }
    if (!recipient) return;
    setLockedRecipient(recipient);
    setOpen(true);
  };
  return <>
    <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size={showLabel ? "default" : "icon"} className={cn(!showLabel && "size-8 shrink-0 rounded-full", "text-muted-foreground hover:text-foreground", showLabel && "gap-2", streamingRunning && "text-primary", className)} aria-label={triggerLabel} ref={triggerRef} onClick={openDialog}><span className="relative inline-flex"><Zap className={cn("size-4 fill-yellow-400 text-yellow-400", iconClassName)} />{streamingRunning && <span aria-hidden="true" className={cn("absolute -right-1 -top-1 size-1.5 rounded-full ring-2 ring-background", listening?.status === "active" ? "bg-primary motion-safe:animate-pulse" : listening?.status === "error" ? "bg-destructive" : "bg-amber-500")} />}</span>{showLabel && <span>{actionLabel}</span>}</Button></TooltipTrigger><TooltipContent>{streamingRunning ? `Streaming sats ${listening?.session?.amountSats ?? 0}/min` : isBoostagram ? "Send a boostagram" : `Zap ${recipientRole.toLowerCase()}`}</TooltipContent></Tooltip>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className={cn("max-h-[90dvh] overflow-y-auto", showingStream ? "sm:max-w-md" : "sm:max-w-sm", video && "z-[80]")}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">{showingStream ? <Coins className="size-5 text-primary" /> : <Zap className="size-5 text-primary" />} {showingStream ? "Streaming sats" : isBoostagram ? "Send a boostagram" : `Support ${recipientRole.toLowerCase()}`}</DialogTitle>
          <DialogDescription>{showingStream ? (listening?.currentTrack?.title ? <>Stream sats automatically while you listen to <strong className="break-words text-foreground">{listening.currentTrack.title}</strong>.</> : "Stream sats automatically while you listen.") : <>Paying {recipientRole.toLowerCase()}: <strong className="break-words text-foreground">{recipientName}</strong><br />{chatEvent ? "For their chat message" : zapEvent?.kind === 30003 ? "For their playlist on Ostrify" : isBoostagram && (profileKey || wavlakeArtist) ? "For their podcast on Ostrify" : profileKey || wavlakeArtist ? "For their music on Ostrify" : track?.title ? `For “${track.title}”` : feedLightning ? `For “${feedLightning.name}”` : "For their podcast"}</>}</DialogDescription>
        </DialogHeader>
        {streamingSats && listening && !isBoostagram && !streamingRunning && (
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1" role="tablist" aria-label="Payment mode">
            <button type="button" role="tab" aria-selected={tipMode === "once"} onClick={() => setTipMode("once")} className={cn("rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary", tipMode === "once" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>Tip once</button>
            <button type="button" role="tab" aria-selected={tipMode === "stream"} onClick={() => setTipMode("stream")} className={cn("rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary", tipMode === "stream" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>Stream per minute</button>
          </div>
        )}
        {showingStream ? <ListeningSatsPanel onMinimize={() => close(false)} /> : <>
        <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground" role="status" aria-live="polite">
          <p className="font-medium text-foreground">{walletStatus === "sidecar" ? "Sidecar wallet detected" : walletStatus === "available" ? "Browser Lightning wallet detected" : walletStatus === "unsupported" ? "Browser wallet detected, but it does not support payments" : "No browser Lightning wallet detected"}</p>
          <p className="mt-1">{hasBrowserWallet ? "Ostrify can request a payment; your wallet may ask for approval." : "Unlock your wallet extension and check its site access. You can still pay an invoice manually."}</p>
          {nwcConnections.length > 0 && <p className="mt-1">Connected NWC wallet{nwcConnections.length === 1 ? "" : "s"}: {nwcConnections.map((connection) => connection.alias).join(", ")}.</p>}
          {!hasBrowserWallet && <button type="button" className="mt-2 font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2" onClick={() => setWalletStatus(getBrowserWallet().status)}>Check again</button>}
        </div>
        {invoice && expired ? <div className="space-y-4">
          <p role="alert" className="text-center text-sm font-medium text-destructive">This invoice has expired. Create a new one to continue.</p>
          <p className="text-center text-xs text-muted-foreground">{paymentUncertain ? "If your wallet already sent the payment, it will still be confirmed here once the payment arrives. Otherwise create a new invoice." : "Nothing was charged. Lightning invoices expire so an old QR code can’t be paid later."}</p>
          <Button type="button" className="w-full" onClick={() => void createInvoice()} disabled={isCreating}><Zap className="size-4" /> {isCreating ? (retryNote ? "Retrying…" : "Creating invoice…") : "Create a new invoice"}</Button>
          {retryNote && <p role="status" aria-live="polite" className="text-center text-xs text-muted-foreground">{retryNote}</p>}
          <Button type="button" variant="outline" className="w-full" onClick={() => close(false)}>Done</Button>
        </div> : invoice ? <div className="space-y-4">
          <p className="text-center text-lg font-semibold">{amount} sats</p>
          <p className="text-center text-xs text-muted-foreground">{message ? (noteSent ? "The payment request included your message. The recipient’s service controls how it is displayed." : "This payment provider does not support attaching the full message.") : "No message was included with this payment."}{publicPostHint}</p>
          {expiresAt !== null && <p className="text-center text-xs text-muted-foreground">Invoice expires at {new Date(expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>}
          <div className="mx-auto w-fit rounded-lg bg-white p-3"><QRCodeCanvas value={`lightning:${invoice}`} size={220} className="block size-52 max-w-full" /></div>
          <div className="space-y-2"><Label htmlFor="player-zap-invoice">Lightning invoice</Label><div className="flex gap-2"><Input id="player-zap-invoice" value={invoice} readOnly className="min-w-0 font-mono text-xs" onClick={(event) => event.currentTarget.select()} /><Button type="button" variant="outline" size="icon" onClick={() => void copyInvoice()} aria-label="Copy Lightning invoice">{copied ? <Check className="size-4" /> : <Copy className="size-4" />}</Button></div></div>
          {hasBrowserWallet && <Button type="button" className="w-full" onClick={() => void payWithBrowserWallet()} disabled={isPaying || paymentUncertain || isCreating}><Zap className="size-4" /> {isPaying ? "Waiting for wallet…" : walletStatus === "sidecar" ? "Pay with Sidecar" : "Pay with browser wallet"}</Button>}
          {nwcConnections.map((connection) => (
            <Button
              key={connection.connectionString}
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => void payWithNwc(connection)}
              disabled={isPaying || paymentUncertain || isCreating}
            >
              <Wallet className="size-4" /> {isPaying ? "Waiting for wallet…" : `Pay with ${connection.alias}`}
            </Button>
          ))}
          <Button type="button" variant={hasBrowserWallet ? "outline" : "default"} className="w-full" onClick={() => { window.location.href = `lightning:${invoice}`; }} disabled={isPaying || paymentUncertain}><ExternalLink className="size-4" /> Open Lightning wallet</Button>
          <p className="text-center text-xs text-muted-foreground">{paymentUncertain ? "Payment status is unknown. Check your wallet’s history before paying again." : receiptWatch && receiptWatch.relays.length > 0 ? "Waiting for a zap receipt. Some providers or relays may not deliver one; check your wallet if it doesn’t arrive." : "Payment is completed in your wallet. Ostrify cannot automatically confirm a manual payment."}</p>
          <Button type="button" variant="outline" className="w-full" onClick={() => close(false)} disabled={isPaying}>Done</Button>
        </div> : <div className="space-y-4">
          <div className="grid grid-cols-4 gap-2">{AMOUNTS.map((sats) => <Button key={sats} type="button" variant={amount === String(sats) ? "default" : "outline"} onClick={() => setAmount(String(sats))}>{sats}</Button>)}</div>
          <div className="space-y-2"><Label htmlFor="player-zap-amount">Amount in sats</Label><Input id="player-zap-amount" type="number" min="1" step="1" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="numeric" /></div>
          {isBoostagram ? <div className="space-y-2"><div className="flex items-center justify-between gap-2"><Label htmlFor="player-zap-boost-message">Boostagram message</Label><span className="text-xs text-muted-foreground">{boostMessage.length}/{MAX_BOOST_MESSAGE_LENGTH}</span></div><Textarea id="player-zap-boost-message" value={boostMessage} onChange={(event) => setBoostMessage(event.target.value)} maxLength={MAX_BOOST_MESSAGE_LENGTH} rows={3} placeholder={`Write a message for ${recipientName} (optional)`} /><p className="text-xs text-muted-foreground">{messageHint}</p></div> : <div className="space-y-1"><p className="text-sm font-medium">Message to {recipientRole.toLowerCase()}</p><p className="rounded-lg border bg-muted/30 p-3 text-sm">{message}</p><p className="text-xs text-muted-foreground">{messageHint}</p></div>}
          <Button type="button" className="w-full" onClick={() => void createInvoice()} disabled={isCreating}><Zap className="size-4" /> {isCreating ? (retryNote ? "Retrying…" : "Creating invoice…") : `Continue with ${amount || "0"} sats`}</Button>
          {retryNote && <p role="status" aria-live="polite" className="text-center text-xs text-muted-foreground">{retryNote}</p>}
          <p className="text-center text-xs text-muted-foreground">{canAttachZap ? "A signed Nostr zap request will be sent to the recipient’s provider." : "This will be a Lightning payment, completed in your wallet."}</p>
        </div>}
        </>}
      </DialogContent>
    </Dialog>
  </>;
}
