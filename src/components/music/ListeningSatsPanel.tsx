import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Coins, Loader2, Minus, Pause, Play, Square, Wallet } from "lucide-react";
import { Link } from "react-router-dom";
import { useNWC } from "@/hooks/useNWCContext";
import { useListeningSats } from "@/hooks/useListeningSatsContext";
import type { StreamPaymentMethod, StreamTipRecord } from "@/hooks/useStreamSats";
import { streamSatsLimits, validateStreamAmount } from "@/lib/streamSats";
import {
  getBrowserWallet,
  hasUsableBrowserWallet,
  type WalletStatus,
} from "@/lib/browserWallet";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

const QUICK_AMOUNTS = [10, 21, 50, 100, 500];

type PaymentMethodOption = {
  id: string;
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

function pauseDetail(reason: ReturnType<typeof useListeningSats>["pauseReason"]): string {
  switch (reason) {
    case "playback":
      return "Playback paused";
    case "unsupported":
      return "No Lightning address";
    case "resolving":
      return "Checking address…";
    case "user":
      return "Paused";
    default:
      return "Paused";
  }
}

function statusLabel(status: ReturnType<typeof useListeningSats>["status"], pauseReason: ReturnType<typeof useListeningSats>["pauseReason"], paying: boolean): string {
  if (status === "starting") return "Starting";
  if (status === "active") return paying ? "Paying…" : "Active";
  if (status === "paused") return pauseDetail(pauseReason);
  if (status === "error") return "Paused";
  return "Ready";
}

function nextPaymentLabel(listening: ReturnType<typeof useListeningSats>): string {
  if (listening.status === "error") return "Paused";
  if (listening.status === "paused") return pauseDetail(listening.pauseReason);
  if (listening.paying) return "Paying…";
  const remainingMs = listening.session ? listening.session.nextTipAt - listening.now : 0;
  return remainingMs <= 0 ? "Due now" : formatRemaining(remainingMs);
}

function TipRow({ tip }: { tip: StreamTipRecord }) {
  const time = new Date(tip.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const label = tip.status === "paid" ? `${tip.sats.toLocaleString()} sats` : tip.status === "unknown" ? "Unknown" : "Failed";
  return (
    <li className="flex min-w-0 items-center justify-between gap-3 text-xs">
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        {tip.status === "paid" ? <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0 text-primary" /> : tip.status === "unknown" ? <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-amber-600 dark:text-amber-300" /> : <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-destructive" />}
        <Clock aria-hidden="true" className="size-3 shrink-0" />
        <span className="shrink-0 tabular-nums">{time}</span>
        {tip.note && <span className="min-w-0 truncate" title={tip.note}>{tip.note}</span>}
      </span>
      <span className="shrink-0 font-medium tabular-nums">{label}</span>
    </li>
  );
}

/**
 * Music and podcast streaming sats controls. This is rendered inside the existing
 * player zap dialog, so streaming sats needs no extra player-bar icon.
 */
export function ListeningSatsPanel({ onMinimize }: { onMinimize?: () => void }) {
  const nwc = useNWC();
  const listening = useListeningSats();
  const [amount, setAmount] = useState("21");
  const [selectedIdentity, setSelectedIdentity] = useState("");
  const [walletStatus, setWalletStatus] = useState<WalletStatus>(() => {
    if (typeof window === "undefined") return "not-found";
    return getBrowserWallet().status;
  });

  useEffect(() => {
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
  }, []);

  const methodOptions: PaymentMethodOption[] = [
    ...nwc.connections.map((connection, index) => ({
      id: `listening-nwc-${index}`,
      identity: `nwc:${connection.connectionString}`,
      label: connection.alias,
      detail: connection.connectionString === nwc.activeConnection
        ? "Nostr Wallet Connect · default wallet"
        : "Nostr Wallet Connect",
      method: { kind: "nwc" as const, connectionString: connection.connectionString, label: connection.alias },
    })),
    ...(hasUsableBrowserWallet(walletStatus) ? [{
      id: "listening-webln",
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

  const recipient = listening.recipient;
  const limits = recipient && recipient.params.callback ? streamSatsLimits(recipient.params) : null;
  const trimmedAmount = amount.trim();
  const parsedAmount = /^\d+$/.test(trimmedAmount) ? Number(trimmedAmount) : NaN;
  const amountError = recipient && limits && Number.isFinite(parsedAmount)
    ? validateStreamAmount(parsedAmount, recipient.params)
    : recipient ? "Enter a positive whole number of sats." : "";
  const hourlyEstimate = Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount * 60 : 0;
  const presets = limits
    ? QUICK_AMOUNTS.filter((preset) => preset >= limits.minSats && preset <= limits.maxSats)
    : QUICK_AMOUNTS;

  const session = listening.session;
  const running = listening.status !== "idle";
  const active = listening.status === "active";
  const paidCount = session?.paidCount ?? 0;
  const paidSats = session?.paidSats ?? 0;
  const methodLabel = session?.method.label ?? "";
  const recipientReady = !!recipient && !!recipient.params.callback;
  const recipientName = recipient?.name ?? listening.currentTrack?.artist ?? "this creator";
  const canStart = !!selectedOption && recipientReady && !amountError && listening.supported;
  const canResume = listening.status === "error" || (listening.status === "paused" && listening.pauseReason === "user");

  const startSession = () => {
    if (!selectedOption || amountError || !recipientReady) return;
    void listening.start(parsedAmount, selectedOption.method);
  };

  if (running && session) {
    const pausedByPlayback = listening.status === "paused" && listening.pauseReason === "playback";
    const pausedUnsupported = listening.status === "paused" && listening.pauseReason === "unsupported";
    const resolving = listening.status === "paused" && listening.pauseReason === "resolving";
    return (
      <div className="w-full min-w-0 max-w-full space-y-4">
        <p className="sr-only" role="status" aria-live="polite">
          {listening.status === "error"
            ? "Streaming sats paused"
            : active && listening.paying
              ? `Paying ${session.amountSats.toLocaleString()} sats`
              : `Streaming sats ${statusLabel(listening.status, listening.pauseReason, listening.paying).toLowerCase()}`}
        </p>
        <div className="min-w-0 space-y-3 rounded-lg border bg-muted/30 p-4">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-2xl font-semibold tabular-nums">
                {session.amountSats.toLocaleString()} <span className="text-sm font-normal text-muted-foreground">sats / minute</span>
              </p>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {recipientReady ? `Now tipping ${recipientName}` : `Waiting for ${listening.currentTrack?.title ? "a supported track" : "playback"}`} · {methodLabel}
              </p>
            </div>
            <Badge
              variant={listening.status === "error" ? "destructive" : active ? "default" : "secondary"}
              className="max-w-[45%] shrink-0 truncate"
            >
              {statusLabel(listening.status, listening.pauseReason, listening.paying)}
            </Badge>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-3 text-sm">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Next payment</p>
              <p className="break-words font-medium tabular-nums">{nextPaymentLabel(listening)}</p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Paid so far</p>
              <p className="break-words font-medium tabular-nums">
                {paidSats.toLocaleString()} sats
                <span className="block text-xs font-normal text-muted-foreground">
                  {paidCount} {paidCount === 1 ? "payment" : "payments"}
                </span>
              </p>
            </div>
          </div>
          {pausedByPlayback && (
            <p className="text-xs text-muted-foreground">
              Playback is paused. The one-minute countdown restarts when you play.
            </p>
          )}
          {pausedUnsupported && (
            <p className="text-xs text-muted-foreground">
              {listening.supported
                ? `No Lightning address for “${listening.currentTrack?.title ?? "this track"}”. Payments resume automatically when a track or episode with a Lightning recipient plays.`
                : "Streaming sats is available for music and podcast episodes. Payments resume when one plays."}
            </p>
          )}
          {resolving && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              Checking this track’s Lightning address…
            </p>
          )}
          {listening.status === "paused" && listening.pauseReason === "user" && (
            <p className="text-xs text-muted-foreground">
              Streaming sats is paused. Resume to restart the one-minute countdown.
            </p>
          )}
          {active && listening.paying && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              Creating an invoice and paying {session.amountSats.toLocaleString()} sats…
            </p>
          )}
        </div>

        {listening.status === "error" && listening.error && (
          <Alert variant="destructive" className="min-w-0">
            <AlertTriangle />
            <AlertTitle>Payment paused</AlertTitle>
            <AlertDescription className="min-w-0 break-words [overflow-wrap:anywhere]">{listening.error}</AlertDescription>
          </Alert>
        )}

        {session.tips.length > 0 && (
          <div className="min-w-0 space-y-2">
            <p className="text-xs font-medium text-muted-foreground">Recent payments</p>
            <ul className="min-w-0 space-y-1.5 rounded-lg border p-3">
              {session.tips.slice(-5).reverse().map((tip) => <TipRow key={tip.id} tip={tip} />)}
            </ul>
          </div>
        )}

        <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
          {active && (
            <Button type="button" variant="outline" className="min-w-0 flex-1" onClick={listening.pause}>
              <Pause aria-hidden="true" className="size-4" /> Pause
            </Button>
          )}
          {canResume && (
            <Button type="button" className="min-w-0 flex-1" onClick={listening.resume}>
              <Play aria-hidden="true" className="size-4" /> Resume
            </Button>
          )}
          <Button
            type="button"
            variant={active ? "destructive" : "outline"}
            className="min-w-0 flex-1"
            onClick={() => listening.stop()}
            disabled={listening.stopping}
          >
            {listening.stopping
              ? <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              : <Square aria-hidden="true" className="size-4" />}
            {listening.stopping ? "Stopping after payment…" : "Stop"}
          </Button>
          {onMinimize && (
            <Button type="button" variant="ghost" className="min-w-0 flex-1" onClick={onMinimize}>
              <Minus aria-hidden="true" className="size-4" /> Minimize
            </Button>
          )}
        </div>
        <p className="text-center text-xs text-muted-foreground">
          Streaming follows playback. The first payment is made after one minute of listening.
        </p>
      </div>
    );
  }

  if (listening.status === "starting") {
    return (
      <div className="w-full min-w-0 max-w-full space-y-4">
        <div className="flex min-w-0 flex-col items-center gap-2 rounded-lg border bg-muted/30 p-6 text-center" role="status" aria-live="polite">
          <Loader2 aria-hidden="true" className="size-5 animate-spin text-primary" />
          <p className="text-sm font-medium">Starting streaming sats…</p>
          <p className="break-words text-xs text-muted-foreground">
            Resolving {recipientName}’s Lightning address and preparing your payment method. No payment is made until the first minute is up.
          </p>
        </div>
        <div className="flex min-w-0 gap-2">
          <Button type="button" variant="outline" className="flex-1" onClick={() => listening.stop()}>
            Cancel
          </Button>
          {onMinimize && (
            <Button type="button" variant="ghost" className="flex-1" onClick={onMinimize}>
              <Minus aria-hidden="true" className="size-4" /> Minimize
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 max-w-full space-y-5">
      {listening.lastSummary && (
        <div className="rounded-lg border bg-muted/30 p-3 text-sm">
          Last session tipped <strong>{listening.lastSummary.paidSats.toLocaleString()} sats</strong> in{" "}
          {listening.lastSummary.paidCount} {listening.lastSummary.paidCount === 1 ? "payment" : "payments"}.
        </div>
      )}

      {listening.error && (
        <Alert variant="destructive" className="min-w-0">
          <AlertTriangle />
          <AlertTitle>Could not start streaming</AlertTitle>
          <AlertDescription className="min-w-0 break-words [overflow-wrap:anywhere]">{listening.error}</AlertDescription>
        </Alert>
      )}

      {!listening.supported && (
        <Alert>
          <Coins />
          <AlertTitle>Streaming sats is for music and podcasts</AlertTitle>
          <AlertDescription>
            Play a music track or a podcast episode to stream sats while you listen.
          </AlertDescription>
        </Alert>
      )}

      {listening.supported && !recipientReady && (
        <Alert>
          <Coins />
          <AlertTitle>{listening.recipientLoading ? "Checking the Lightning address…" : "This track has no Lightning address"}</AlertTitle>
          <AlertDescription>
            {listening.recipientLoading
              ? "Ostrify is looking up where this track’s artist, publisher or podcast show accepts Lightning payments."
              : "The artist, publisher or podcast show for this track has not published a usable Lightning address, so streaming sats cannot start here."}
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <Label htmlFor="listening-sats-amount">Sats per minute</Label>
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
          id="listening-sats-amount"
          type="number"
          min="1"
          step="1"
          inputMode="numeric"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          aria-invalid={!!amountError}
          aria-describedby="listening-sats-amount-description"
        />
        <div id="listening-sats-amount-description" className="space-y-1 text-xs text-muted-foreground">
          {limits && recipientReady && (
            <p>This Lightning address accepts {limits.minSats.toLocaleString()}–{limits.maxSats.toLocaleString()} sats per payment.</p>
          )}
          {hourlyEstimate > 0 && (
            <p>About {hourlyEstimate.toLocaleString()} sats per hour of listening.</p>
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
                <Link to="/settings?tab=wallet" onClick={onMinimize}>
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
              const id = `listening-sats-method-${option.id}`;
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
            Want another option? <Link to="/settings?tab=wallet" onClick={onMinimize} className="font-medium text-primary underline underline-offset-4">Manage wallets in Settings</Link>.
          </p>
        )}
      </div>

      <div className="space-y-3 rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
        <p>
          The current creator is paid once per minute while you listen. The first payment happens after one minute.
          Payments pause when playback pauses or the current track has no Lightning address, then resume when a supported track plays.
        </p>
        <p>
          Your wallet enforces the connection’s permissions and spending budget. Closing or reloading the page stops
          streaming sats; it never resumes automatically.
        </p>
      </div>

      <Button
        type="button"
        className="w-full"
        onClick={startSession}
        disabled={!canStart}
      >
        <Coins aria-hidden="true" className="size-4" />
        {selectedOption && Number.isFinite(parsedAmount) && parsedAmount > 0 && !amountError
          ? `Start ${parsedAmount.toLocaleString()} sats/min`
          : "Start streaming sats"}
      </Button>
    </div>
  );
}
