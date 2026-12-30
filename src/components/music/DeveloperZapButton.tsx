import { useEffect, useRef, useState } from "react";
import { bech32 } from "@scure/base";
import { Check, Copy, ExternalLink, Zap } from "lucide-react";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { useToast } from "@/hooks/useToast";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useInvoiceExpired } from "@/hooks/useInvoiceExpired";
import { useInvoiceSettled } from "@/hooks/useInvoiceSettled";
import { invoiceExpiresAt } from "@/lib/bolt11";
import { withTimeout, ZAP_SIGN_TIMEOUT_MS } from "@/lib/browserWallet";
import { requestLnurlInvoice } from "@/lib/lnurlInvoice";
import { lnurlToUrl, resolveLnurlPay } from "@/lib/lnurlPay";
import { celebratePayment } from "@/lib/zapCelebration";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QRCodeCanvas } from "@/components/ui/qrcode";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const DEVELOPER_LIGHTNING_ADDRESS = "Gavriellecondor35-026d@blitzwalletapp.com";
const DEVELOPER_PUBKEY = "0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed";
const SUGGESTED_AMOUNTS = [21, 100, 500, 1000];

export function DeveloperZapDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const [amount, setAmount] = useState("100");
  const [invoice, setInvoice] = useState<string | null>(null);
  const [verifyUrl, setVerifyUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  // The amount the invoice was created for, so a confirmed payment is celebrated with it.
  const [invoiceSats, setInvoiceSats] = useState(0);
  const [isCreating, setIsCreating] = useState(false);
  const [retryNote, setRetryNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const dialogSession = useRef(0);
  const invoiceAbort = useRef<AbortController | null>(null);
  const expired = useInvoiceExpired(expiresAt);

  useEffect(() => {
    if (!open) {
      dialogSession.current++;
      invoiceAbort.current?.abort();
      invoiceAbort.current = null;
      setInvoice(null);
      setVerifyUrl(null);
      setExpiresAt(null);
      setCopied(false);
      setIsCreating(false);
      setRetryNote(null);
    }
  }, [open]);

  // The Lightning service reports when the invoice is paid, so a payment from any wallet is confirmed
  // with the same celebration the player's zap button shows.
  useInvoiceSettled({
    invoice: open ? invoice : null,
    verifyUrl,
    onSettled: (paidInvoice) => {
      onOpenChange(false);
      toast({ title: "Payment received", description: "Thank you for supporting Ostrify!" });
      celebratePayment({ key: paidInvoice, sats: invoiceSats });
    },
  });

  const createInvoice = async () => {
    const sats = Number(amount);
    if (!Number.isSafeInteger(sats) || sats <= 0 || sats > Number.MAX_SAFE_INTEGER / 1000) {
      toast({ title: "Enter a valid amount", description: "Choose a positive whole number of sats.", variant: "destructive" });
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
      const params = await resolveLnurlPay({ lud16: DEVELOPER_LIGHTNING_ADDRESS }, controller.signal, { onRetry, shouldContinue });
      const amountMsat = sats * 1000;
      if (amountMsat < params.minSendable || amountMsat > params.maxSendable) {
        throw new Error(`This Lightning address accepts ${Math.ceil(params.minSendable / 1000)}–${Math.floor(params.maxSendable / 1000)} sats.`);
      }
      const nostrPubkey = params.nostrPubkey;
      const canAttachZap = !!(user && params.allowsNostr && nostrPubkey && /^[0-9a-f]{64}$/i.test(nostrPubkey));
      const requestInvoice = async (withZap: boolean, allowOpaqueCommitment = false) => {
        const query: Record<string, string> = {};
        // An invoice may commit to the zap request or, if the service ignored it, to LUD-06 metadata.
        const commitments = [params.metadata];
        if (withZap && canAttachZap && user && nostrPubkey) {
          const lnurlUrl = lnurlToUrl({ lud16: DEVELOPER_LIGHTNING_ADDRESS });
          const lnurl = lnurlUrl ? bech32.encode("lnurl", bech32.toWords(new TextEncoder().encode(lnurlUrl)), false) : undefined;
          const relays = [...new Set(config.relayMetadata.relays.filter((relay) => relay.read || relay.write).map((relay) => relay.url))];
          const signedRequest = await withTimeout(
            user.signer.signEvent({
              kind: 9734,
              content: "Supporting Ostrify development",
              created_at: Math.floor(Date.now() / 1000),
              tags: [
                ["relays", ...relays],
                ["amount", String(amountMsat)],
                ["p", DEVELOPER_PUBKEY],
                ...(lnurl ? [["lnurl", lnurl]] : []),
              ],
            }),
            ZAP_SIGN_TIMEOUT_MS,
            "The remote signer did not respond in time.",
          );
          const requestJson = JSON.stringify(signedRequest);
          commitments.unshift(requestJson);
          query.nostr = requestJson;
          if (lnurl) query.lnurl = lnurl;
        }
        return requestLnurlInvoice({
          callback: params.callback,
          amountMsat,
          params: query,
          commitments,
          allowOpaqueCommitment,
          fetchOptions: { signal: controller.signal, onRetry, shouldContinue },
        });
      };

      let result: Awaited<ReturnType<typeof requestInvoice>>;
      let plainFallback = false;
      if (!canAttachZap) {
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
        setInvoiceSats(sats);
        setExpiresAt(invoiceExpiresAt(result.decoded));
        setVerifyUrl(result.verifyUrl ?? null);
        setInvoice(result.pr);
        if (plainFallback) toast({ title: "Sent as a plain Lightning payment", description: "This service could not attach your Nostr zap request, so the payment won’t show as a Nostr zap." });
      }
    } catch (error) {
      if (session === dialogSession.current) {
        toast({
          title: "Could not create payment invoice",
          description: error instanceof Error ? error.message : "Please try again or use the Lightning address directly.",
          variant: "destructive",
        });
      }
    } finally {
      if (invoiceAbort.current === controller) invoiceAbort.current = null;
      if (session === dialogSession.current) {
        setIsCreating(false);
        setRetryNote(null);
      }
    }
  };

  const copyInvoice = async () => {
    if (!invoice) return;
    try {
      await navigator.clipboard.writeText(invoice);
      setCopied(true);
      toast({ title: "Invoice copied", description: "Open your Lightning wallet and paste the invoice." });
    } catch {
      toast({ title: "Could not copy invoice", description: "Select and copy the invoice text instead.", variant: "destructive" });
    }
  };

  return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Zap className="size-5 text-primary" /> Zap the developer</DialogTitle>
            <DialogDescription>Support Ostrify’s development with a Bitcoin Lightning payment.</DialogDescription>
          </DialogHeader>

          {invoice && expired ? (
            <div className="space-y-4">
              <p role="alert" className="text-center text-sm font-medium text-destructive">This invoice has expired. Create a new one to continue.</p>
              <p className="text-center text-xs text-muted-foreground">Nothing was charged. Lightning invoices expire so an old QR code can’t be paid later.</p>
              <Button type="button" className="w-full" onClick={() => void createInvoice()} disabled={isCreating}>
                <Zap className="size-4" /> {isCreating ? (retryNote ? "Retrying…" : "Creating invoice…") : "Create a new invoice"}
              </Button>
              {retryNote && <p role="status" aria-live="polite" className="text-center text-xs text-muted-foreground">{retryNote}</p>}
              <Button type="button" variant="outline" className="w-full" onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          ) : invoice ? (
            <div className="space-y-4">
              <p className="text-center text-lg font-semibold">{invoiceSats} sats</p>
              {expiresAt !== null && <p className="text-center text-xs text-muted-foreground">Invoice expires at {new Date(expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>}
              <div className="mx-auto w-fit rounded-lg bg-white p-3"><QRCodeCanvas value={`lightning:${invoice}`} size={220} className="block size-52 max-w-full" /></div>
              <div className="space-y-2">
                <Label htmlFor="developer-invoice">Lightning invoice</Label>
                <div className="flex gap-2">
                  <Input id="developer-invoice" value={invoice} readOnly className="min-w-0 font-mono text-xs" onClick={(event) => event.currentTarget.select()} />
                  <Button type="button" variant="outline" size="icon" onClick={() => void copyInvoice()} aria-label="Copy Lightning invoice">{copied ? <Check className="size-4" /> : <Copy className="size-4" />}</Button>
                </div>
              </div>
              <Button type="button" className="w-full" onClick={() => { window.location.href = `lightning:${invoice}`; }}>
                <ExternalLink className="size-4" /> Open Lightning wallet
              </Button>
              <p className="text-center text-xs text-muted-foreground" role="status" aria-live="polite">{verifyUrl ? "Scan the QR code or copy the invoice to pay with any Lightning wallet. This closes by itself once your payment arrives." : "Scan the QR code or copy the invoice to pay with any Lightning wallet."}</p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-4 gap-2">
                {SUGGESTED_AMOUNTS.map((sats) => (
                  <Button key={sats} type="button" variant={amount === String(sats) ? "default" : "outline"} onClick={() => setAmount(String(sats))}>
                    {sats}
                  </Button>
                ))}
              </div>
              <div className="space-y-2">
                <Label htmlFor="developer-zap-amount">Amount in sats</Label>
                <Input id="developer-zap-amount" type="number" min="1" step="1" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="numeric" />
              </div>
              <Button type="button" className="w-full" onClick={() => void createInvoice()} disabled={isCreating}>
                <Zap className="size-4" /> {isCreating ? (retryNote ? "Retrying…" : "Creating invoice…") : `Continue with ${amount || "0"} sats`}
              </Button>
              {retryNote && <p role="status" aria-live="polite" className="text-center text-xs text-muted-foreground">{retryNote}</p>}
              <p className="text-center text-xs text-muted-foreground">
                {user ? "If the recipient supports Nostr zaps, Ostrify will attach your signed zap request." : "No login required. Your wallet will handle the payment."}
              </p>
              <p className="text-center text-xs text-muted-foreground">{isMobile ? "Payments are completed in your Lightning wallet." : "Scan the invoice with your Lightning wallet to complete the payment."}</p>
            </div>
          )}
        </DialogContent>
      </Dialog>
  );
}
