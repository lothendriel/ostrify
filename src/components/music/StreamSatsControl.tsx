import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coins,
  Loader2,
  Maximize2,
  Minus,
  Pause,
  Play,
  Square,
  Wallet,
  X,
} from "lucide-react";
import type { TunestrStream } from "@/hooks/useTunestrStreams";
import { useNWC } from "@/hooks/useNWCContext";
import {
  useStreamSats,
  useStreamSatsRecipient,
  type StreamPaymentMethod,
  type StreamTipRecord,
} from "@/hooks/useStreamSats";
import { streamSatsLimits, validateStreamAmount } from "@/lib/streamSats";
import {
  getBrowserWallet,
  hasUsableBrowserWallet,
  type WalletStatus,
} from "@/lib/browserWallet";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

const QUICK_AMOUNTS = [10, 21, 50, 100, 500];

type PaymentMethodOption = {
  /** Opaque radio value; never put the NWC connection secret in the DOM. */
  id: string;
  /** Stable identity used for selecting between renders. */
  identity: string;
  label: string;
  detail: string;
  method: StreamPaymentMethod;
};

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function statusLabel(status: ReturnType<typeof useStreamSats>["status"]): string {
  if (status === "starting") return "Starting";
  if (status === "active") return "Active";
  if (status === "paused") return "Paused";
  if (status === "error") return "Paused";
  return "Ready";
}

/**
 * How the wait for the next payment is shown: a countdown, or a state that takes its place.
 * Shared by the dialog and the minimized bar so both always say the same thing.
 */
function describeNextPayment(sats: ReturnType<typeof useStreamSats>): { countdown: boolean; label: string } {
  if (sats.status === "error" || sats.status === "paused") return { countdown: false, label: "Paused" };
  if (sats.tabHidden) return { countdown: false, label: "Tab hidden" };
  if (sats.paying) return { countdown: false, label: "Paying…" };
  const remainingMs = sats.session ? sats.session.nextTipAt - sats.now : 0;
  return remainingMs <= 0
    ? { countdown: false, label: "Due now" }
    : { countdown: true, label: formatRemaining(remainingMs) };
}

/**
 * Minimized view of a running session: a slim bar inside the player card, so the stream stays
 * fully visible and the session can still be paused or stopped without reopening the dialog.
 * The player supplies the element this bar is rendered into.
 */
function StreamSatsBar({ sats, onExpand }: { sats: ReturnType<typeof useStreamSats>; onExpand: () => void }) {
  const status = sats.status;
  const session = sats.session;
  const timing = describeNextPayment(sats);
  const stopLabel = sats.stopping ? "Stopping streaming sats after this payment" : "Stop streaming sats";

  return (
    <div
      role="group"
      aria-label={`Streaming sats, ${statusLabel(status).toLowerCase()}`}
      // The text stays in the normal foreground colour: the status colours are too faint for
      // small text on the player card in some themes. The tint and the status icon carry the colour.
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 px-2 py-1 text-xs text-foreground sm:px-3",
        status === "active" && "bg-primary/10",
        (status === "paused" || status === "starting") && "bg-amber-500/10",
        status === "error" && "bg-destructive/10",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 font-medium">
          {status === "active" && (
            <span aria-hidden="true" className="relative flex size-2 shrink-0 text-primary">
              <span className="absolute inline-flex size-full rounded-full bg-current opacity-60 motion-safe:animate-ping" />
              <span className="relative inline-flex size-2 rounded-full bg-current" />
            </span>
          )}
          {status === "starting" && <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-amber-700 dark:text-amber-300" />}
          {status === "paused" && <Pause aria-hidden="true" className="size-3.5 shrink-0 text-amber-700 dark:text-amber-300" />}
          {status === "error" && <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-destructive" />}
          {status === "active" ? <span className="sr-only">Active</span> : statusLabel(status)}
        </span>
        {session && (
          <span className="tabular-nums">
            {session.amountSats.toLocaleString()} <span className="text-muted-foreground">sats/min</span>
          </span>
        )}
        {status === "active" && (
          <span className="tabular-nums">{timing.countdown ? `Next in ${timing.label}` : timing.label}</span>
        )}
        {status === "error" && sats.error && (
          <span className="min-w-0 truncate text-muted-foreground" title={sats.error}>{sats.error}</span>
        )}
        {session && session.paidCount > 0 && (
          <span className="tabular-nums">
            {session.paidSats.toLocaleString()} <span className="text-muted-foreground">sats paid</span>
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {status === "active" && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Pause streaming sats" title="Pause" onClick={sats.pause}>
            <Pause aria-hidden="true" className="size-4" />
          </Button>
        )}
        {(status === "paused" || status === "error") && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Resume streaming sats" title="Resume" onClick={sats.resume}>
            <Play aria-hidden="true" className="size-4" />
          </Button>
        )}
        {status === "starting" ? (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel streaming sats" title="Cancel" onClick={() => sats.stop()}>
            <X aria-hidden="true" className="size-4" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            aria-label={stopLabel}
            title={sats.stopping ? "Stopping after payment…" : "Stop"}
            disabled={sats.stopping}
            onClick={() => sats.stop()}
          >
            {sats.stopping
              ? <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              : <Square aria-hidden="true" className="size-4" />}
          </Button>
        )}
        <Button type="button" variant="outline" size="icon-sm" aria-label="Expand streaming sats" title="Expand" onClick={onExpand}>
          <Maximize2 aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function TipRow({ tip }: { tip: StreamTipRecord }) {
  const time = new Date(tip.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const label = tip.status === "paid" ? `+${tip.sats.toLocaleString()} sats` : tip.status === "unknown" ? "Status unknown" : "Not paid";
  return (
    <li className="flex items-center justify-between gap-2 text-xs">
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        {tip.status === "paid"
          ? <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          : <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-destructive" />}
        <Clock aria-hidden="true" className="size-3 shrink-0" />
        <span className="tabular-nums">{time}</span>
        {tip.note && <span className="truncate" title={tip.note}>{tip.note}</span>}
      </span>
      <span className="shrink-0 font-medium tabular-nums">{label}</span>
    </li>
  );
}

type StreamSatsSession = {
  sats: ReturnType<typeof useStreamSats>;
  recipient: ReturnType<typeof useStreamSatsRecipient>;
};

const StreamSatsSessionContext = createContext<StreamSatsSession | null>(null);

/**
 * Holds the streaming sats session for the open stream above the video player, so switching to
 * the audio-only player (which unmounts the video card) does not stop a running session.
 */
export function StreamSatsProvider({ stream, ended, children }: {
  stream: TunestrStream | null;
  ended?: boolean;
  children: ReactNode;
}) {
  const recipient = useStreamSatsRecipient(stream);
  const sats = useStreamSats({ stream, recipient, ended });
  return (
    <StreamSatsSessionContext.Provider value={{ sats, recipient }}>
      {children}
    </StreamSatsSessionContext.Provider>
  );
}

function useStreamSatsSession(): StreamSatsSession {
  const session = useContext(StreamSatsSessionContext);
  if (!session) throw new Error("StreamSatsControl must be rendered within StreamSatsProvider");
  return session;
}

/**
 * Per-minute tipping control for a live stream with a verified creator event.
 * A connected NWC wallet or browser WebLN wallet can be chosen for the session.
 * While a session runs, its minimized form is a slim bar rendered into the element
 * the player passes as `barContainer`, so the dialog can be put away while watching.
 */
export function StreamSatsControl({ stream, minimized, barContainer }: {
  stream: TunestrStream;
  minimized: boolean;
  /** Element in the player card that the minimized session bar is rendered into. */
  barContainer?: HTMLElement | null;
}) {
  const nwc = useNWC();
  const { sats, recipient } = useStreamSatsSession();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("21");
  const [selectedIdentity, setSelectedIdentity] = useState("");
  const [walletStatus, setWalletStatus] = useState<WalletStatus>(() => {
    if (typeof window === "undefined") return "not-found";
    return getBrowserWallet().status;
  });

  useEffect(() => {
    if (!open) return;
    const refresh = () => setWalletStatus(getBrowserWallet().status);
    window.addEventListener("webln:ready", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const interval = window.setInterval(refresh, 2000);
    refresh();
    return () => {
      window.removeEventListener("webln:ready", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(interval);
    };
  }, [open]);

  const methodOptions: PaymentMethodOption[] = [
    ...nwc.connections.map((connection, index) => ({
      id: `nwc-${index}`,
      identity: `nwc:${connection.connectionString}`,
      label: connection.alias,
      detail: connection.connectionString === nwc.activeConnection
        ? "Nostr Wallet Connect · default wallet"
        : "Nostr Wallet Connect",
      method: { kind: "nwc" as const, connectionString: connection.connectionString, label: connection.alias },
    })),
    ...(hasUsableBrowserWallet(walletStatus) ? [{
      id: "webln",
      identity: "webln",
      label: walletStatus === "sidecar" ? "Sidecar wallet" : "Browser Lightning wallet",
      detail: "WebLN · your wallet may ask you to approve each payment",
      method: { kind: "webln" as const, label: walletStatus === "sidecar" ? "Sidecar" : "Browser wallet" },
    }] : []),
  ];
  const defaultIdentity = nwc.activeConnectionRecord
    ? `nwc:${nwc.activeConnectionRecord.connectionString}`
    : methodOptions[0]?.identity ?? "";
  const effectiveIdentity = methodOptions.some((option) => option.identity === selectedIdentity) ? selectedIdentity : defaultIdentity;
  const selectedOption = methodOptions.find((option) => option.identity === effectiveIdentity);

  const trimmedAmount = amount.trim();
  const parsedAmount = /^\d+$/.test(trimmedAmount) ? Number(trimmedAmount) : NaN;
  const limits = recipient ? streamSatsLimits(recipient.params) : null;
  const amountError = recipient && Number.isFinite(parsedAmount)
    ? validateStreamAmount(parsedAmount, recipient.params)
    : "Enter a positive whole number of sats.";
  const hourlyEstimate = Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount * 60 : 0;
  const presets = limits
    ? QUICK_AMOUNTS.filter((preset) => preset >= limits.minSats && preset <= limits.maxSats)
    : QUICK_AMOUNTS;

  const session = sats.session;
  const running = sats.status !== "idle";
  const active = sats.status === "active";
  const paidCount = session?.paidCount ?? 0;
  const paidSats = session?.paidSats ?? 0;
  const methodLabel = session?.method.label ?? "";

  // Hide the control for streams without a Lightning recipient unless this component is
  // tracking a session (so the user can always stop an active session).
  if (!stream.isLive) return null;
  if (!recipient && sats.status === "idle" && !sats.lastSummary) return null;
  // In the minimized header only a running session needs to stay visible.
  if (minimized && !running) return null;

  const openDialog = () => {
    if (recipient && limits && limits.minSats <= limits.maxSats) {
      const current = /^\d+$/.test(trimmedAmount) ? Number(trimmedAmount) : NaN;
      if (!Number.isFinite(current) || validateStreamAmount(current, recipient.params)) {
        setAmount(String(Math.min(Math.max(21, limits.minSats), limits.maxSats)));
      }
    }
    setOpen(true);
  };

  const startSession = () => {
    if (!selectedOption || amountError) return;
    void sats.start(parsedAmount, selectedOption.method);
  };

  const triggerLabel = running && session
    ? `Streaming sats: ${session.amountSats} sats per minute, ${statusLabel(sats.status).toLowerCase()}. Open streaming sats.`
    : sats.status === "starting"
      ? "Starting streaming sats. Open streaming sats."
      : "Stream sats every minute";
  const trigger = (
    <Button
      type="button"
      variant={running ? "outline" : "ghost"}
      size="sm"
      className={cn(
        "h-9 shrink-0 rounded-full",
        running && session
          ? cn(
            // The label stays in the normal text colour so it keeps its contrast on the tinted pill;
            // the border and the status icon carry the colour.
            "gap-1.5 px-2.5 text-xs font-semibold",
            sats.status === "active" && "border-primary/50 bg-primary/10 hover:bg-primary/15",
            (sats.status === "paused" || sats.status === "starting") && "border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/15",
            sats.status === "error" && "border-destructive/50 bg-destructive/10 hover:bg-destructive/15",
          )
          : sats.status === "starting"
            ? "size-9 gap-1.5 border-amber-500/50 bg-amber-500/10 p-0 hover:bg-amber-500/15"
            : "size-9 gap-1.5 p-0 text-muted-foreground hover:text-foreground",
      )}
      aria-label={triggerLabel}
      title={triggerLabel}
      onClick={openDialog}
    >
      {running && session ? (
        <>
          {sats.status === "active" && (
            <span aria-hidden="true" className="relative flex size-2 shrink-0 text-primary">
              <span className="absolute inline-flex size-full rounded-full bg-current opacity-60 motion-safe:animate-ping" />
              <span className="relative inline-flex size-2 rounded-full bg-current" />
            </span>
          )}
          {sats.status === "starting" && <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-amber-700 dark:text-amber-300" />}
          {sats.status === "paused" && <Pause aria-hidden="true" className="size-3.5 shrink-0 text-amber-700 dark:text-amber-300" />}
          {sats.status === "error" && <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-destructive" />}
          <span className="tabular-nums">{minimized ? session.amountSats : `${session.amountSats}/min`}</span>
          {sats.paying && !minimized && <Loader2 aria-hidden="true" className="size-3 shrink-0 animate-spin" />}
        </>
      ) : sats.status === "starting" ? (
        <>
          <Loader2 aria-hidden="true" className="size-4 animate-spin text-amber-700 dark:text-amber-300" />
          <span className="sr-only">Starting streaming sats</span>
        </>
      ) : (
        <>
          <Coins aria-hidden="true" className="size-4" />
          <span className="sr-only">Stream sats every minute</span>
        </>
      )}
    </Button>
  );

  return (
    <>
      {trigger}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="z-[80] max-h-[90dvh] overflow-y-auto sm:max-w-md"
          overlayClassName="z-[75]"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Coins aria-hidden="true" className="size-5 text-primary" />
              Streaming sats
            </DialogTitle>
            <DialogDescription>
              Tip {recipient?.name ?? "the stream creator"} automatically while this stream is live.
            </DialogDescription>
          </DialogHeader>

          {running && session ? (
            <div className="space-y-4">
              {/* Announce state changes only: the countdown changes every second and stays out of the live region. */}
              <p className="sr-only" role="status" aria-live="polite">
                {sats.status === "error"
                  ? "Streaming sats paused"
                  : active && sats.paying
                    ? `Paying ${session.amountSats.toLocaleString()} sats`
                    : active && sats.tabHidden
                      ? "Streaming sats paused while this tab is hidden"
                      : `Streaming sats ${statusLabel(sats.status).toLowerCase()}`}
              </p>
              <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-2xl font-semibold tabular-nums">
                      {session.amountSats.toLocaleString()} <span className="text-sm font-normal text-muted-foreground">sats / minute</span>
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      to {recipient?.name ?? "stream creator"} · {methodLabel}
                    </p>
                  </div>
                  <Badge
                    variant={sats.status === "error" ? "destructive" : sats.status === "active" ? "default" : "secondary"}
                    className="shrink-0"
                  >
                    {statusLabel(sats.status)}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">Next payment</p>
                    <p className="font-medium tabular-nums">{describeNextPayment(sats).label}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Paid so far</p>
                    <p className="font-medium tabular-nums">
                      {paidSats.toLocaleString()} sats
                      <span className="block text-xs font-normal text-muted-foreground">
                        {paidCount} {paidCount === 1 ? "payment" : "payments"}
                      </span>
                    </p>
                  </div>
                </div>
                {active && sats.tabHidden && (
                  <p className="text-xs text-muted-foreground">
                    Payments pause while this tab is hidden. The countdown restarts when the tab is visible again.
                  </p>
                )}
                {sats.status === "paused" && (
                  <p className="text-xs text-muted-foreground">
                    Streaming is paused. Resume to restart the one-minute countdown.
                  </p>
                )}
                {sats.status === "active" && sats.paying && (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                    Creating an invoice and paying {session.amountSats.toLocaleString()} sats…
                  </p>
                )}
              </div>

              {sats.status === "error" && sats.error && (
                <Alert variant="destructive">
                  <AlertTriangle />
                  <AlertTitle>Payment paused</AlertTitle>
                  <AlertDescription>{sats.error}</AlertDescription>
                </Alert>
              )}

              {session.tips.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Recent payments</p>
                  <ul className="space-y-1.5 rounded-lg border p-3">
                    {session.tips.slice(-5).reverse().map((tip) => <TipRow key={tip.id} tip={tip} />)}
                  </ul>
                </div>
              )}

              <div className="flex flex-col gap-2 sm:flex-row">
                {sats.status === "active" && (
                  <Button type="button" variant="outline" className="flex-1" onClick={sats.pause}>
                    <Pause aria-hidden="true" className="size-4" /> Pause
                  </Button>
                )}
                {(sats.status === "paused" || sats.status === "error") && (
                  <Button type="button" className="flex-1" onClick={sats.resume}>
                    <Play aria-hidden="true" className="size-4" /> Resume
                  </Button>
                )}
                {sats.status === "starting" ? (
                  <Button type="button" variant="outline" className="flex-1" onClick={() => sats.stop()}>
                    Cancel
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant={sats.status === "active" ? "destructive" : "outline"}
                    className="flex-1"
                    onClick={() => sats.stop()}
                    disabled={sats.stopping}
                  >
                    {sats.stopping
                      ? <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                      : <Square aria-hidden="true" className="size-4" />}
                    {sats.stopping ? "Stopping after payment…" : "Stop"}
                  </Button>
                )}
                <Button type="button" variant="ghost" className="flex-1" onClick={() => setOpen(false)}>
                  <Minus aria-hidden="true" className="size-4" /> Minimize
                </Button>
              </div>
              <p className="text-center text-xs text-muted-foreground">
                Minimize to keep watching. Streaming continues, and the first payment is made after one minute.
              </p>
            </div>
          ) : sats.status === "starting" ? (
            <div className="space-y-4">
              <div className="flex flex-col items-center gap-2 rounded-lg border bg-muted/30 p-6 text-center" role="status" aria-live="polite">
                <Loader2 aria-hidden="true" className="size-5 animate-spin text-primary" />
                <p className="text-sm font-medium">Starting streaming sats…</p>
                <p className="text-xs text-muted-foreground">
                  Resolving {recipient?.name ?? "the creator"}’s Lightning address and preparing your payment method. No payment is made until the first minute is up.
                </p>
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" className="flex-1" onClick={() => sats.stop()}>
                  Cancel
                </Button>
                <Button type="button" variant="ghost" className="flex-1" onClick={() => setOpen(false)}>
                  <Minus aria-hidden="true" className="size-4" /> Minimize
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {sats.lastSummary && (
                <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                  Last session tipped <strong>{sats.lastSummary.paidSats.toLocaleString()} sats</strong> in{" "}
                  {sats.lastSummary.paidCount} {sats.lastSummary.paidCount === 1 ? "payment" : "payments"}.
                </div>
              )}

              {sats.error && (
                <Alert variant="destructive">
                  <AlertTriangle />
                  <AlertTitle>Could not start streaming</AlertTitle>
                  <AlertDescription>{sats.error}</AlertDescription>
                </Alert>
              )}

              <div className="space-y-2">
                <Label htmlFor="stream-sats-amount">Sats per minute</Label>
                {presets.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {presets.map((preset) => (
                      <Button
                        key={preset}
                        type="button"
                        size="sm"
                        variant={amount === String(preset) ? "default" : "outline"}
                        onClick={() => setAmount(String(preset))}
                      >
                        {preset}
                      </Button>
                    ))}
                  </div>
                )}
                <Input
                  id="stream-sats-amount"
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  aria-invalid={!!amountError}
                  aria-describedby="stream-sats-amount-description"
                />
                <div id="stream-sats-amount-description" className="space-y-1 text-xs text-muted-foreground">
                  {limits && (
                    <p>This Lightning address accepts {limits.minSats.toLocaleString()}–{limits.maxSats.toLocaleString()} sats per payment.</p>
                  )}
                  {hourlyEstimate > 0 && (
                    <p>About {hourlyEstimate.toLocaleString()} sats per hour while the stream stays live.</p>
                  )}
                  {amountError && trimmedAmount !== "" && <p role="alert" className="text-destructive">{amountError}</p>}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">Pay with</p>
                {methodOptions.length === 0 ? (
                  <Alert>
                    <Wallet />
                    <AlertTitle>Connect a Lightning wallet</AlertTitle>
                    <AlertDescription>
                      <p>
                        Streaming sats needs a wallet that can pay without scanning a QR code each minute. Connect a
                        Nostr Wallet Connect wallet in Settings, or install a browser Lightning wallet.
                      </p>
                      <Button asChild size="sm" variant="outline">
                        <Link to="/settings?tab=wallet" onClick={() => setOpen(false)}>
                          <Wallet aria-hidden="true" className="size-4" /> Open wallet settings
                        </Link>
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : (
                  <RadioGroup
                    value={selectedOption?.id ?? ""}
                    onValueChange={(value) => {
                      const option = methodOptions.find((candidate) => candidate.id === value);
                      if (option) setSelectedIdentity(option.identity);
                    }}
                    aria-label="Payment method for streaming sats"
                    className="gap-2"
                  >
                    {methodOptions.map((option) => {
                      const id = `stream-sats-method-${option.id}`;
                      return (
                        <div key={option.id} className="flex items-start gap-3 rounded-lg border border-border/60 p-3">
                          <RadioGroupItem id={id} value={option.id} aria-describedby={`${id}-detail`} className="mt-0.5" />
                          <div className="min-w-0">
                            <Label htmlFor={id} className="block cursor-pointer text-sm font-medium">{option.label}</Label>
                            <p id={`${id}-detail`} className="text-xs text-muted-foreground">{option.detail}</p>
                          </div>
                        </div>
                      );
                    })}
                  </RadioGroup>
                )}
                {methodOptions.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Want another option? <Link to="/settings?tab=wallet" onClick={() => setOpen(false)} className="font-medium text-primary underline underline-offset-4">Manage wallets in Settings</Link>.
                  </p>
                )}
              </div>

              <div className="space-y-3 rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                <p>
                  The creator is paid once per minute while the stream is live. The first payment happens after one
                  minute. Payments pause while this tab is hidden, and stop when the stream ends or a payment fails.
                </p>
                <p>
                  Your wallet enforces the connection’s permissions and spending budget. Closing or reloading the page
                  stops streaming sats; it never resumes automatically.
                </p>
              </div>

              <Button
                type="button"
                className="w-full"
                onClick={startSession}
                disabled={!selectedOption || !!amountError || !recipient}
              >
                <Coins aria-hidden="true" className="size-4" />
                {selectedOption && Number.isFinite(parsedAmount) && parsedAmount > 0 && !amountError
                  ? `Start ${parsedAmount.toLocaleString()} sats/min`
                  : "Start streaming sats"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {barContainer && running
        ? createPortal(<StreamSatsBar sats={sats} onExpand={openDialog} />, barContainer)
        : null}
    </>
  );
}
